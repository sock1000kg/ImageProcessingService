/**
 * Worker dispatch command schema and serializer for image redaction tasks.
 */
import { BatchConfig, DetectionMode, OutputFormat, OutputQuality, RedactionStyle, RedactionTarget } from "../types";
import { isVideoFilename } from "../media-types";

/**
 * Extension of a job's result file. Why videos short-circuit here: the output format setting only applies to images,
 * and keeping the rule in one place stops a caller from forgetting it (a rerun once wrote a video to `result.jpg`).
 */
export function resolveOutputExtension(format: OutputFormat, inputFilenameOrExt: string): string {
  if (isVideoFilename(inputFilenameOrExt)) return "mp4";
  if (format === "original") {
    let ext = inputFilenameOrExt;
    if (ext.includes(".")) {
      ext = ext.slice(ext.lastIndexOf(".") + 1);
    }
    ext = ext.toLowerCase().trim();
    if (ext === "jpeg") return "jpg";
    return ext || "jpg";
  }
  const fmt = format.toLowerCase().trim();
  if (fmt === "jpeg") return "jpg";
  return fmt;
}

export interface ImageRedactCommand {
  jobId: string;
  batchId?: string;
  type: "image-redact";
  input: {
    bucket: string;
    key: string;
  };
  output: {
    bucket: string;
    key: string;
  };
  params: {
    redaction: {
      targets: RedactionTarget[];
      style: RedactionStyle;
      strength?: number;
      padding: number;
    };
    output: {
      quality: OutputQuality;
    };
    // Per-class detection thresholds per Contract §2A
    confidenceThresholds: {
      face: number;
      plate: number;
    };
    detection: {
      mode: DetectionMode;
    };
    reviewThreshold: number;
    whitelist?: {
      faces: Array<{ bucket: string; key: string }>;
      similarityThreshold: number;
      plates?: string[];
    };
  };
}

export interface VideoRedactCommand extends Omit<ImageRedactCommand, "type" | "output"> {
  type: "video-redact";
  output: ImageRedactCommand["output"];
}

export function buildVideoRedactCommand(options: {
  jobId: string;
  batchId: string;
  inputKey: string;
  outputKey: string;
  config: BatchConfig;
  whitelistKeys?: string[];
}): VideoRedactCommand {
  const image = buildImageRedactCommand(options);
  return { ...image, type: "video-redact", output: { bucket: "results", key: options.outputKey } };
}

export function buildImageRedactCommand(options: {
  jobId: string;
  batchId: string;
  inputKey: string;
  outputKey: string;
  config: BatchConfig;
  whitelistKeys?: string[];
}): ImageRedactCommand {
  const { jobId, batchId, inputKey, outputKey, config, whitelistKeys } = options;

  const redaction: {
    targets: RedactionTarget[];
    style: RedactionStyle;
    strength?: number;
    padding: number;
  } = {
    targets: config.targets,
    style: config.style,
    padding: config.padding,
  };
  if (config.strength !== undefined) {
    redaction.strength = config.strength;
  }

  // Why: Replaces single threshold with per-class face and plate thresholds per Contract §2A.
  const params: ImageRedactCommand["params"] = {
    redaction,
    output: {
      quality: config.quality,
    },
    confidenceThresholds: {
      face: config.faceConfidenceThreshold,
      plate: config.plateConfidenceThreshold,
    },
    detection: {
      mode: config.detectionMode,
    },
    reviewThreshold: config.reviewThreshold,
  };

  if ((whitelistKeys && whitelistKeys.length > 0) || config.whitelistPlates.length > 0) {
    params.whitelist = {
      faces: (whitelistKeys ?? []).map((key) => ({ bucket: "uploads", key })),
      similarityThreshold: config.similarityThreshold,
      ...(config.whitelistPlates.length > 0 ? { plates: config.whitelistPlates } : {}),
    };
  }

  return {
    jobId,
    batchId,
    type: "image-redact",
    input: {
      bucket: "uploads",
      key: inputKey,
    },
    output: {
      bucket: "results",
      key: outputKey,
    },
    params,
  };
}

/**
 * Single bounding box in original image pixels passed to the image-render worker.
 */
export interface RenderBox {
  label: string;
  box: [number, number, number, number];
}

/**
 * Worker dispatch command for re-rendering an image with explicit bounding boxes per Contract §2C.
 */
export interface ImageRenderCommand {
  jobId: string;
  batchId?: string;
  type: "image-render";
  input: {
    bucket: string;
    key: string;
  };
  output: {
    bucket: string;
    key: string;
  };
  params: {
    redaction: {
      style: RedactionStyle;
      strength?: number;
      padding: number;
    };
    output: {
      quality: OutputQuality;
    };
    boxes: RenderBox[];
  };
}

/**
 * Builds the redaction parameter block for render commands, omitting strength when undefined
 * (for example, blackout style carries no strength field per Contract §2C/§2D).
 */
export function toRedactionParams(redaction: { style: RedactionStyle; strength?: number; padding: number }): {
  style: RedactionStyle;
  strength?: number;
  padding: number;
} {
  const redactionParams: {
    style: RedactionStyle;
    strength?: number;
    padding: number;
  } = {
    style: redaction.style,
    padding: redaction.padding,
  };
  if (redaction.strength !== undefined) {
    redactionParams.strength = redaction.strength;
  }
  return redactionParams;
}

/**
 * Serializes an image-render command to re-render a completed image without re-running AI detection.
 *
 * Why boxes instead of detection thresholds: The render job applies redaction filters to pre-selected
 * boxes (existing kept detections plus user additions) directly, bypassing neural inference.
 */
export function buildImageRenderCommand(options: {
  jobId: string;
  batchId: string;
  inputKey: string;
  outputKey: string;
  redaction: {
    style: RedactionStyle;
    strength?: number;
    padding: number;
  };
  quality: OutputQuality;
  boxes: RenderBox[];
}): ImageRenderCommand {
  const { jobId, batchId, inputKey, outputKey, redaction, quality, boxes } = options;

  return {
    jobId,
    batchId,
    type: "image-render",
    input: {
      bucket: "uploads",
      key: inputKey,
    },
    output: {
      bucket: "results",
      key: outputKey,
    },
    params: {
      redaction: toRedactionParams(redaction),
      output: {
        quality,
      },
      boxes,
    },
  };
}

/**
 * User-drawn keyframed bounding box track passed to the video-render worker per Contract §2D.
 */
export interface CustomTrack {
  keyframes: Array<{ ms: number; box: [number, number, number, number] }>;
  endMs: number;
}

/**
 * Worker dispatch command for re-rendering a completed video with selected track IDs and custom tracks per Contract §2D.
 */
export interface VideoRenderCommand {
  jobId: string;
  batchId?: string;
  type: "video-render";
  input: {
    bucket: string;
    key: string;
  };
  output: {
    bucket: string;
    key: string;
  };
  params: {
    redaction: {
      style: RedactionStyle;
      strength?: number;
      padding: number;
    };
    output: {
      quality: OutputQuality;
    };
    tracks: {
      bucket: string;
      key: string;
    };
    redactTrackIds: number[];
    customTracks: CustomTrack[];
  };
}

/**
 * Reads the constant-frame-rate copy key from a video job's result summary.
 *
 * Why a helper: several services need the copy's key, and most jobs have none (constant-frame-rate uploads, older jobs).
 */
export function videoSourceKey(resultSummary: unknown): string | null {
  if (typeof resultSummary !== "object" || resultSummary === null) {
    return null;
  }
  const sourceKey = (resultSummary as Record<string, unknown>).sourceKey;
  return typeof sourceKey === "string" && sourceKey.length > 0 ? sourceKey : null;
}

/**
 * Serializes a video-render command to re-render a completed video from its saved tracks file per Contract §2D.
 *
 * Why tracksKey instead of re-running detection: Reuses the original job's tracks.json.gz so users can toggle
 * detected tracks or add keyframed boxes without repeating YOLO + ByteTrack inference.
 * Why sourceKey: The Engine rendered the result from the CFR copy, so re-rendering the upload would use different
 * frame times; when the copy exists it is the render input too.
 */
export function buildVideoRenderCommand(options: {
  jobId: string;
  batchId: string;
  inputKey: string;
  outputKey: string;
  redaction: {
    style: RedactionStyle;
    strength?: number;
    padding: number;
  };
  quality: OutputQuality;
  tracksKey: string;
  redactTrackIds: number[];
  customTracks: CustomTrack[];
  sourceKey: string | null;
}): VideoRenderCommand {
  const {
    jobId,
    batchId,
    inputKey,
    outputKey,
    redaction,
    quality,
    tracksKey,
    redactTrackIds,
    customTracks,
    sourceKey,
  } = options;

  return {
    jobId,
    batchId,
    type: "video-render",
    input: sourceKey ? { bucket: "results", key: sourceKey } : { bucket: "uploads", key: inputKey },
    output: {
      bucket: "results",
      key: outputKey,
    },
    params: {
      redaction: toRedactionParams(redaction),
      output: {
        quality,
      },
      tracks: {
        bucket: "results",
        key: tracksKey,
      },
      redactTrackIds,
      customTracks,
    },
  };
}

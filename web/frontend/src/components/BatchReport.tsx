/**
 * Batch report presentation component displaying detection aggregate totals and flagged review images.
 */
import React, { useEffect, useState } from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { BatchReport as Report, Detection, ReportImage, ReportWhitelistPerson } from "../types";
import { Banner } from "./ui/Banner";
import { formatClockRange, isVideoFilename } from "../utils/format";
import { StatTile } from "./ui/StatTile";
import { usePresignedUrl } from "../hooks/usePresignedUrl";

export interface BatchReportProps {
  report: Report | null;
  /** License plates the batch was configured to leave unredacted (from the batch config, not the report). */
  allowedPlates?: string[];
  onSelectImage?: (jobId: string) => void;
  /** Invoked when the user clicks a specific allow-list track match inside a video row. */
  onSelectVideoMatch?: (jobId: string, trackId: number) => void;
}

/**
 * Props for {@link ReportImageItem}.
 */
export interface ReportImageItemProps {
  /** The primary display title of the image (e.g. filename). */
  title: string;
  /** Optional supplementary details or notes shown alongside the title. */
  detail?: string;
  /** Selection handler invoked when the item is clicked or activated via keyboard. */
  onSelect?: () => void;
}

/**
 * Clickable row representing a batch image in report sections (such as review candidates
 * or whitelist matched images), providing keyboard and mouse selection into the batch viewer.
 */
export function ReportImageItem({ title, detail, onSelect }: ReportImageItemProps) {
  return (
    <div
      className={`review-report-item ${onSelect ? "clickable" : ""}`.trim()}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (onSelect && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <strong>{title}</strong>
      {detail ? <span>{detail}</span> : null}
    </div>
  );
}

interface WhitelistPersonThumbnailProps {
  batchId: string;
  n: number;
  label: string;
}

/**
 * Thumbnail rendering for a whitelisted person's enrolled reference image.
 *
 * Why fallback placeholder: Uploaded whitelist files are deleted upon batch completion, or an allow list
 * reference photo may have been purged, in which case a neutral placeholder is shown instead of a broken img.
 */
function WhitelistPersonThumbnail({ batchId, n, label }: WhitelistPersonThumbnailProps) {
  const { url, loading, error } = usePresignedUrl(`/api/batches/${batchId}/whitelist/${n}/url`);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [url]);

  return (
    <div className="thumbnail-container">
      {loading || error || !url || imgError ? (
        <div className="thumbnail-placeholder" aria-hidden="true" />
      ) : (
        <img src={url} alt={label} onError={() => setImgError(true)} />
      )}
      <span className="thumbnail-badge">#{n}</span>
    </div>
  );
}

interface WhitelistPersonSectionProps {
  batchId: string;
  person: ReportWhitelistPerson;
  reportImagesById: Map<string, ReportImage>;
  onSelectImage?: (jobId: string) => void;
  onSelectVideoMatch?: (jobId: string, trackId: number) => void;
}

function formatWhitelistSummary(person: ReportWhitelistPerson): string {
  let imageCount = 0;
  let videoCount = 0;
  for (const item of person.images) {
    if (isVideoFilename(item.originalFilename)) {
      videoCount += 1;
    } else {
      imageCount += 1;
    }
  }
  const mediaParts: string[] = [];
  if (imageCount > 0) mediaParts.push(`${imageCount} image(s)`);
  if (videoCount > 0) mediaParts.push(`${videoCount} video(s)`);
  if (mediaParts.length === 0) {
    mediaParts.push(`${person.imageCount} image(s)`);
  }
  return `${mediaParts.join(", ")}, ${person.detectionCount} detection(s)`;
}

type VideoWhitelistMatch = Detection & { trackId: number };

function getVideoWhitelistMatches(reportImage: ReportImage | undefined, whitelistRef: number): VideoWhitelistMatch[] {
  return (reportImage?.detections ?? [])
    .filter(
      (d): d is VideoWhitelistMatch =>
        Boolean(d.whitelisted) && d.whitelistRef === whitelistRef && typeof d.trackId === "number",
    )
    .sort((a, b) => (a.startMs ?? a.bestFrameMs ?? 0) - (b.startMs ?? b.bestFrameMs ?? 0));
}

/**
 * Expandable person card summarizing detections of a single whitelisted reference photo.
 *
 * Why collapsed by default: Whitelist sections can contain many reference candidates; keeping them
 * collapsed keeps the overview compact and uncluttered.
 * Why plain div when 0 images: If there are no images to show, providing an expand/collapse toggle
 * is misleading and creates unnecessary interactive noise.
 */
function WhitelistPersonSection({
  batchId,
  person,
  reportImagesById,
  onSelectImage,
  onSelectVideoMatch,
}: WhitelistPersonSectionProps) {
  const [open, setOpen] = useState(false);
  const n = person.whitelistRef + 1;
  const label = person.name && person.name.trim().length > 0 ? person.name : `Allow list #${n}`;
  const hasImages = Boolean(person.images && person.images.length > 0);

  const headerContent = (
    <>
      <WhitelistPersonThumbnail batchId={batchId} n={n} label={label} />
      <div className="file-row-info">
        <strong>{label}</strong>
        <span>{formatWhitelistSummary(person)}</span>
      </div>
      {hasImages && (
        <span className={`chevron ${open ? "open" : ""}`} aria-hidden="true">
          <CaretDownIcon aria-hidden />
        </span>
      )}
    </>
  );

  return (
    <div className="whitelist-person">
      {hasImages ? (
        <button
          type="button"
          className="file-row whitelist-person-button"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          {headerContent}
        </button>
      ) : (
        <div className="file-row whitelist-person-row">{headerContent}</div>
      )}

      {open && hasImages && (
        <div className="review-report-list scroll-list">
          {person.images.map((image) => {
            const isVideo = isVideoFilename(image.originalFilename);
            const matches = isVideo
              ? getVideoWhitelistMatches(reportImagesById.get(image.jobId), person.whitelistRef)
              : [];

            if (!isVideo || matches.length === 0) {
              return (
                <ReportImageItem
                  key={image.jobId}
                  title={image.originalFilename}
                  onSelect={onSelectImage ? () => onSelectImage(image.jobId) : undefined}
                />
              );
            }

            return (
              <div key={image.jobId} className="whitelist-video-group">
                <ReportImageItem
                  title={image.originalFilename}
                  detail={`${matches.length} match(es)`}
                  onSelect={onSelectImage ? () => onSelectImage(image.jobId) : undefined}
                />
                <div
                  className="whitelist-video-matches"
                  role="group"
                  aria-label={`Matches in ${image.originalFilename}`}
                >
                  {matches.map((track, idx) => {
                    const sim = typeof track.similarity === "number" ? ` · ${Math.round(track.similarity * 100)}%` : "";
                    return (
                      <button
                        key={track.trackId}
                        type="button"
                        className="ghost-button whitelist-match-chip"
                        onClick={() =>
                          onSelectVideoMatch
                            ? onSelectVideoMatch(image.jobId, track.trackId)
                            : onSelectImage?.(image.jobId)
                        }
                      >
                        #{idx + 1} · {formatClockRange(track.startMs, track.endMs, track.bestFrameMs) ?? "View match"}
                        {sim}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Formats aggregate detection metrics and lists images requiring manual verification.
 */
export function BatchReport({ report, allowedPlates = [], onSelectImage, onSelectVideoMatch }: BatchReportProps) {
  if (!report) {
    return <div className="empty-inline">Report is not available yet.</div>;
  }

  const reportImagesById = new Map(report.images.map((img) => [img.jobId, img]));

  const items: Array<[string, number]> = [
    ["Faces", report.totals.faces],
    ["Plates", report.totals.plates],
    ["Redacted", report.totals.redacted],
    ["Allow-listed", report.totals.whitelisted],
    ["Low confidence", report.totals.lowConfidence],
    ["Items needing review", report.reviewImages.length],
    ["Detections needing review", report.reviewDetections.length],
  ];

  return (
    <div className="report-panel">
      <div className="report-metrics">
        {items.map(([label, value]) => (
          <StatTile key={label} label={label} value={value} />
        ))}
      </div>

      <div className="report-column">
        <h4>Needs review</h4>
        {report.reviewImages.length > 0 ? (
          <section className="review-report-list scroll-list" aria-label="Review candidates">
            <Banner variant="warning">{report.reviewImages.length} item(s) need review.</Banner>
            {report.reviewImages.map((image) => {
              // A video row shows just its name: its flagged tracks are listed, with times, in the video viewer.
              const notes = isVideoFilename(image.originalFilename)
                ? undefined
                : image.reviewNotes && image.reviewNotes.length > 0
                  ? image.reviewNotes.join(" · ")
                  : image.reviewReasons.join(" · ");

              return (
                <ReportImageItem
                  key={image.jobId}
                  title={image.originalFilename}
                  detail={notes}
                  onSelect={onSelectImage ? () => onSelectImage(image.jobId) : undefined}
                />
              );
            })}
          </section>
        ) : (
          <Banner variant="success">No items need review.</Banner>
        )}
      </div>
      <section className="report-section" aria-label="Allow list people">
        <h4>Allow list people</h4>
        {report.whitelistPeople && report.whitelistPeople.length > 0 ? (
          <div className="scroll-list">
            {report.whitelistPeople.map((person) => (
              <WhitelistPersonSection
                key={person.whitelistRef}
                batchId={report.batchId}
                person={person}
                reportImagesById={reportImagesById}
                onSelectImage={onSelectImage}
                onSelectVideoMatch={onSelectVideoMatch}
              />
            ))}
          </div>
        ) : (
          <div className="empty-inline">No allow list detections were returned by the Engine.</div>
        )}
        {allowedPlates.length > 0 && (
          <>
            <h4 className="space-above-2">Allowed license plates</h4>
            <ul className="plate-chips" aria-label="Allowed license plates">
              {allowedPlates.map((plate) => (
                <li key={plate} className="plate-chip">
                  <span>{plate}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  batchConfigToFormConfig,
  DEFAULT_FORM_CONFIG,
  FormConfig,
  RedactionConfigForm,
} from "../src/components/RedactionConfigForm";

describe("Advanced Thresholds Configuration DOM Tests (Task 40 & 77)", () => {
  afterEach(() => {
    cleanup();
  });

  it("changing each threshold by its own label updates the submitted config", () => {
    let configState: FormConfig = { ...DEFAULT_FORM_CONFIG };
    const setConfig = vi.fn((updater: (prev: FormConfig) => FormConfig) => {
      configState = typeof updater === "function" ? updater(configState) : updater;
    });

    render(<RedactionConfigForm config={configState} setConfig={setConfig as any} />);

    // Face confidence
    const faceInput = screen.getByLabelText(/face confidence/i);
    fireEvent.change(faceInput, { target: { value: "0.65" } });
    expect(setConfig).toHaveBeenCalled();
    expect(configState.faceConfidenceThreshold).toBe(0.65);

    // Plate confidence
    const plateInput = screen.getByLabelText(/plate confidence/i);
    fireEvent.change(plateInput, { target: { value: "0.45" } });
    expect(configState.plateConfidenceThreshold).toBe(0.45);

    // Review threshold
    const reviewInput = screen.getByLabelText(/review threshold/i);
    fireEvent.change(reviewInput, { target: { value: "0.55" } });
    expect(configState.reviewThreshold).toBe(0.55);

    // Similarity threshold
    const similarityInput = screen.getByLabelText(/similarity threshold/i);
    fireEvent.change(similarityInput, { target: { value: "0.85" } });
    expect(configState.similarityThreshold).toBe(0.85);
  });

  it("renders output format dropdowns dynamically for video-only, image-only, mixed, and empty selections", () => {
    const setConfig = vi.fn();
    const form = (media?: { hasImages: boolean; hasVideos: boolean }) => (
      <RedactionConfigForm config={{ ...DEFAULT_FORM_CONFIG }} setConfig={setConfig as any} media={media} />
    );

    // Video-only: only the Video output format, shown but not editable (MP4 is the only choice)
    const { rerender } = render(form({ hasImages: false, hasVideos: true }));
    expect(screen.queryByLabelText(/image output format|^output format$/i)).toBeNull();
    const videoSelect = screen.getByLabelText(/video output format/i) as HTMLSelectElement;
    expect(videoSelect.value).toBe("mp4");
    expect(videoSelect.disabled).toBe(true);

    // Mixed (image + video): both dropdowns
    rerender(form({ hasImages: true, hasVideos: true }));
    expect(screen.getByLabelText(/image output format/i)).toBeTruthy();
    expect(screen.getByLabelText(/video output format/i)).toBeTruthy();

    // Image-only: single Output format dropdown, no video dropdown
    rerender(form({ hasImages: true, hasVideos: false }));
    expect(screen.getByLabelText(/^output format$/i)).toBeTruthy();
    expect(screen.queryByLabelText(/video output format/i)).toBeNull();

    // Nothing chosen yet: defaults to the image dropdown
    rerender(form());
    expect(screen.getByLabelText(/^output format$/i)).toBeTruthy();
    expect(screen.queryByLabelText(/video output format/i)).toBeNull();
  });
});

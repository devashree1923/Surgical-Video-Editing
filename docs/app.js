(() => {
  const apiBaseUrl = (window.SURGICAL_EDITOR_CONFIG?.apiBaseUrl || "").replace(/\/$/, "");
  const els = {
    connection: document.querySelector("#connection"),
    connectionLabel: document.querySelector("#connection-label"),
    file: document.querySelector("#video-file"),
    fileName: document.querySelector("#file-name"),
    preview: document.querySelector("#video-preview"),
    empty: document.querySelector("#empty-state"),
    duration: document.querySelector("#video-duration"),
    videoTip: document.querySelector("#video-tip"),
    startTime: document.querySelector("#start-time"),
    endTime: document.querySelector("#end-time"),
    startRange: document.querySelector("#start-range"),
    endRange: document.querySelector("#end-range"),
    startLabel: document.querySelector("#start-label"),
    endLabel: document.querySelector("#end-label"),
    markIn: document.querySelector("#mark-in"),
    markOut: document.querySelector("#mark-out"),
    addClip: document.querySelector("#add-clip"),
    clipList: document.querySelector("#clip-list"),
    clipCount: document.querySelector("#clip-count"),
    export: document.querySelector("#export-edit"),
    exportStatus: document.querySelector("#export-status"),
    analyze: document.querySelector("#analyze-video"),
    analysisBlood: document.querySelector("#analysis-blood"),
    analysisInstruments: document.querySelector("#analysis-instruments"),
    analysisSummary: document.querySelector("#analysis-summary"),
    sampleInterval: document.querySelector("#sample-interval"),
    bloodThreshold: document.querySelector("#blood-threshold"),
    summaryPercent: document.querySelector("#summary-percent"),
    analysisProgress: document.querySelector("#analysis-progress"),
    analysisProgressBar: document.querySelector("#analysis-progress-bar"),
    analysisPercent: document.querySelector("#analysis-percent"),
    analysisStage: document.querySelector("#analysis-stage"),
    analysisStatus: document.querySelector("#analysis-status"),
    analysisResults: document.querySelector("#analysis-results"),
    bloodResults: document.querySelector("#blood-results"),
    bloodSummaryText: document.querySelector("#blood-summary-text"),
    bloodChart: document.querySelector("#blood-chart"),
    addBloodClips: document.querySelector("#add-blood-clips"),
    summaryResults: document.querySelector("#summary-results"),
    summaryDescription: document.querySelector("#summary-description"),
    summaryKeyframes: document.querySelector("#summary-keyframes"),
    addSummaryClips: document.querySelector("#add-summary-clips"),
    instrumentResults: document.querySelector("#instrument-results"),
    instrumentDescription: document.querySelector("#instrument-description"),
    instrumentDetections: document.querySelector("#instrument-detections"),
  };

  const state = {
    file: null,
    objectUrl: null,
    duration: 0,
    start: 0,
    end: 0,
    clips: [],
    apiOnline: false,
    exporting: false,
    analyzing: false,
    analysis: null,
  };

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const formatTime = (seconds) => {
    if (!Number.isFinite(seconds)) return "00:00.0";
    const safeSeconds = Math.max(0, seconds);
    const minutes = Math.floor(safeSeconds / 60);
    const remainder = safeSeconds - minutes * 60;
    return `${String(minutes).padStart(2, "0")}:${remainder.toFixed(1).padStart(4, "0")}`;
  };
  const setStatus = (message, type = "") => {
    els.exportStatus.textContent = message;
    els.exportStatus.className = `export-note${type ? ` ${type}` : ""}`;
  };

  function updateExportButton() {
    els.export.disabled = state.exporting || !state.apiOnline || !state.file || state.clips.length === 0;
    if (state.exporting) return;
    if (!state.apiOnline) {
      setStatus(apiBaseUrl ? "Processing server is offline. Try again after it is available." : "Set the processing server URL in config.js to enable export.");
    } else if (!state.clips.length) {
      setStatus("Add a clip to enable export.");
    }
  }

  function updateAnalysisButton() {
    const selected = els.analysisBlood.checked || els.analysisInstruments.checked || els.analysisSummary.checked;
    els.analyze.disabled = !state.apiOnline || !state.file || !state.duration || state.analyzing || !selected;
  }

  function setAnalysisStatus(message, type = "") {
    els.analysisStatus.textContent = message;
    els.analysisStatus.className = `analysis-status${type ? ` ${type}` : ""}`;
  }

  function setSelection(start, end, source = "") {
    if (!state.duration) return;
    const gap = Math.min(0.1, state.duration);
    let nextStart = clamp(Number(start) || 0, 0, state.duration);
    let nextEnd = clamp(Number(end) || 0, 0, state.duration);
    if (nextEnd - nextStart < gap) {
      if (source === "start") nextStart = Math.max(0, nextEnd - gap);
      else nextEnd = Math.min(state.duration, nextStart + gap);
    }
    state.start = nextStart;
    state.end = nextEnd;
    els.startTime.value = state.start.toFixed(1);
    els.endTime.value = state.end.toFixed(1);
    els.startRange.value = String(state.start);
    els.endRange.value = String(state.end);
    els.startLabel.value = formatTime(state.start);
    els.endLabel.value = formatTime(state.end);
  }

  function enableEditor() {
    [els.startTime, els.endTime, els.startRange, els.endRange, els.markIn, els.markOut, els.addClip].forEach((element) => {
      element.disabled = false;
    });
  }

  function disableEditor() {
    [els.startTime, els.endTime, els.startRange, els.endRange, els.markIn, els.markOut, els.addClip].forEach((element) => {
      element.disabled = true;
    });
  }

  function renderClips() {
    els.clipList.replaceChildren();
    els.clipCount.textContent = `${state.clips.length} ${state.clips.length === 1 ? "clip" : "clips"}`;
    if (!state.clips.length) {
      const empty = document.createElement("li");
      empty.className = "clip-empty";
      empty.textContent = "Your selected clips will be listed here.";
      els.clipList.append(empty);
      updateExportButton();
      return;
    }

    state.clips.forEach((clip, index) => {
      const item = document.createElement("li");
      item.className = "clip-item";

      const number = document.createElement("span");
      number.className = "clip-number";
      number.textContent = String(index + 1).padStart(2, "0");

      const details = document.createElement("span");
      details.className = "clip-details";
      const title = document.createElement("strong");
      title.textContent = `Selected section ${index + 1}`;
      const timing = document.createElement("span");
      timing.textContent = `${formatTime(clip.start)} – ${formatTime(clip.end)} · ${formatTime(clip.end - clip.start)}`;
      details.append(title, timing);

      const tools = document.createElement("span");
      tools.className = "clip-tools";
      const up = makeIconButton("↑", `Move clip ${index + 1} earlier`, () => moveClip(index, -1));
      up.disabled = index === 0;
      const down = makeIconButton("↓", `Move clip ${index + 1} later`, () => moveClip(index, 1));
      down.disabled = index === state.clips.length - 1;
      const remove = makeIconButton("×", `Remove clip ${index + 1}`, () => {
        state.clips.splice(index, 1);
        renderClips();
      });
      tools.append(up, down, remove);
      item.append(number, details, tools);
      els.clipList.append(item);
    });
    updateExportButton();
  }

  function makeIconButton(symbol, label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button";
    button.textContent = symbol;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", action);
    return button;
  }

  function moveClip(index, amount) {
    const newIndex = index + amount;
    if (newIndex < 0 || newIndex >= state.clips.length) return;
    [state.clips[index], state.clips[newIndex]] = [state.clips[newIndex], state.clips[index]];
    renderClips();
  }

  async function checkApi() {
    if (!apiBaseUrl) {
      els.connection.className = "connection offline";
      els.connectionLabel.textContent = "Processing server not configured";
      updateExportButton();
      updateAnalysisButton();
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/api/health`, { cache: "no-store" });
      const health = await response.json();
      state.apiOnline = response.ok && health.ffmpeg_available === true;
      els.connection.className = `connection ${state.apiOnline ? "online" : "offline"}`;
      els.connectionLabel.textContent = state.apiOnline
        ? health.instrument_model_available === false
          ? "Server connected · YOLO model missing"
          : "Processing server connected"
        : "FFmpeg is unavailable";
    } catch (_) {
      state.apiOnline = false;
      els.connection.className = "connection offline";
      els.connectionLabel.textContent = "Processing server unavailable";
    }
    updateExportButton();
    updateAnalysisButton();
  }

  function loadVideo(file) {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.file = file;
    state.clips = [];
    state.analysis = null;
    state.duration = 0;
    state.start = 0;
    state.end = 0;
    renderClips();
    disableEditor();
    updateAnalysisButton();
    els.analysisResults.hidden = true;
    els.analysisProgress.hidden = true;
    setAnalysisStatus(file ? "Loading video metadata…" : "Choose a video to enable analysis.");
    els.fileName.textContent = file ? file.name : "No video selected";
    els.preview.hidden = true;
    els.empty.hidden = false;
    if (!file) {
      els.duration.textContent = "--:--";
      els.videoTip.textContent = "Select a file to load its timeline.";
      updateExportButton();
      updateAnalysisButton();
      return;
    }

    state.objectUrl = URL.createObjectURL(file);
    els.preview.src = state.objectUrl;
    els.preview.hidden = false;
    els.empty.hidden = true;
    els.videoTip.textContent = "The video remains in your browser until you analyze or export your edit.";
    setStatus("Loading video metadata…");
    els.preview.load();
  }

  async function exportEdit() {
    if (!state.file || !state.clips.length || !state.apiOnline) return;
    const form = new FormData();
    form.append("video", state.file);
    form.append("segments_json", JSON.stringify(state.clips));
    state.exporting = true;
    els.export.disabled = true;
    els.export.textContent = "Rendering edit…";
    setStatus("Uploading source and rendering the selected clips. Keep this tab open.");
    try {
      const response = await fetch(`${apiBaseUrl}/api/export`, { method: "POST", body: form });
      if (!response.ok) {
        let message = `Export failed (${response.status}).`;
        try {
          const error = await response.json();
          if (error.detail) message = error.detail;
        } catch (_) { /* Keep the HTTP status message. */ }
        throw new Error(message);
      }
      const result = await response.blob();
      const url = URL.createObjectURL(result);
      const download = document.createElement("a");
      const baseName = (state.file.name.replace(/\.[^.]+$/, "") || "video").replace(/[^a-z0-9_-]+/gi, "_");
      download.href = url;
      download.download = `${baseName}_edited.mp4`;
      document.body.append(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus("Your MP4 is ready and downloading.", "success");
    } catch (error) {
      setStatus(error.message || "Could not export this edit.", "error");
    } finally {
      state.exporting = false;
      els.export.textContent = "Export edited MP4";
      updateExportButton();
    }
  }

  function addSegments(segments, description) {
    const safeSegments = (segments || [])
      .map((segment) => ({
        start: clamp(Number(segment.start), 0, state.duration),
        end: clamp(Number(segment.end), 0, state.duration),
      }))
      .filter((segment) => Number.isFinite(segment.start) && Number.isFinite(segment.end) && segment.end > segment.start);
    if (!safeSegments.length) {
      setAnalysisStatus("There are no usable intervals to add.", "error");
      return;
    }
    state.clips.push(...safeSegments.map((segment) => ({
      start: Number(segment.start.toFixed(3)),
      end: Number(segment.end.toFixed(3)),
    })));
    renderClips();
    setStatus(`${state.clips.length} ${state.clips.length === 1 ? "clip" : "clips"} in your edit.`);
    setAnalysisStatus(`${safeSegments.length} ${description} added to the edit. Review the clip list before export.`, "success");
  }

  function seekTo(timeSeconds) {
    els.preview.currentTime = clamp(Number(timeSeconds) || 0, 0, state.duration);
    els.preview.focus();
  }

  function drawBloodChart(blood) {
    const canvas = els.bloodChart;
    const width = canvas.clientWidth || 640;
    const height = 115;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.clearRect(0, 0, width, height);
    const left = 32;
    const right = width - 8;
    const top = 8;
    const bottom = height - 20;
    const chartHeight = bottom - top;
    context.font = "9px system-ui, sans-serif";
    context.textAlign = "right";
    [0, 50, 100].forEach((value) => {
      const y = bottom - (value / 100) * chartHeight;
      context.strokeStyle = "#303030";
      context.beginPath();
      context.moveTo(left, y);
      context.lineTo(right, y);
      context.stroke();
      context.fillStyle = "#a0a0a0";
      context.fillText(`${value}%`, left - 5, y + 3);
    });
    const thresholdY = bottom - (blood.threshold_percent / 100) * chartHeight;
    context.strokeStyle = "#c77b51";
    context.setLineDash([4, 3]);
    context.beginPath();
    context.moveTo(left, thresholdY);
    context.lineTo(right, thresholdY);
    context.stroke();
    context.setLineDash([]);
    if (blood.points.length) {
      context.strokeStyle = "#4f9cff";
      context.lineWidth = 2;
      context.beginPath();
      blood.points.forEach((point, index) => {
        const x = left + (blood.points.length === 1 ? 0 : index / (blood.points.length - 1)) * (right - left);
        const y = bottom - (point.red_area_percent / 100) * chartHeight;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
      context.lineWidth = 1;
    }
    context.textAlign = "left";
    context.fillStyle = "#a0a0a0";
    context.fillText("Start", left, height - 4);
    context.textAlign = "right";
    context.fillText(formatTime(blood.video_duration_sec), right, height - 4);
  }

  function renderAnalysisResults(result, warnings = []) {
    state.analysis = result;
    els.analysisResults.hidden = true;
    els.bloodResults.hidden = !result.blood;
    els.summaryResults.hidden = !result.summary;
    els.instrumentResults.hidden = !result.instruments;

    if (result.blood) {
      const blood = result.blood;
      els.bloodSummaryText.textContent = `Average red-color area ${blood.average_percent}% · peak ${blood.peak_percent}% · dashed line marks ${blood.threshold_percent}% threshold`;
      drawBloodChart(blood);
    }

    if (result.summary) {
      const summary = result.summary;
      els.summaryDescription.textContent = `${summary.keyframes.length} representative frames from ${summary.sample_count} samples · ${summary.cluster_method} clusters`;
      els.summaryKeyframes.replaceChildren();
      summary.keyframes.forEach((timeSeconds, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "result-time-chip";
        button.textContent = `Frame ${index + 1} · ${formatTime(timeSeconds)}`;
        button.setAttribute("aria-label", `Seek to summary keyframe ${index + 1} at ${formatTime(timeSeconds)}`);
        button.addEventListener("click", () => seekTo(timeSeconds));
        els.summaryKeyframes.append(button);
      });
      els.addSummaryClips.disabled = summary.suggested_segments.length === 0;
    }

    if (result.instruments) {
      const instruments = result.instruments;
      els.instrumentDescription.textContent = `${instruments.detection_count} detections in ${instruments.sample_count} sampled frames · confidence threshold ${Math.round(instruments.confidence_threshold * 100)}%`;
      els.instrumentDetections.replaceChildren();
      if (!instruments.detections.length) {
        const empty = document.createElement("span");
        empty.className = "clip-empty";
        empty.textContent = "No instruments were detected at the sampled times.";
        els.instrumentDetections.append(empty);
      } else {
        instruments.detections.slice(0, 80).forEach((detection) => {
          const chip = document.createElement("span");
          chip.className = "detection-chip";
          const jump = document.createElement("button");
          jump.type = "button";
          jump.textContent = formatTime(detection.time_sec);
          jump.setAttribute("aria-label", `Seek to ${detection.label} detection at ${formatTime(detection.time_sec)}`);
          jump.addEventListener("click", () => seekTo(detection.time_sec));
          const label = document.createElement("span");
          label.textContent = `${detection.label} · ${(detection.confidence * 100).toFixed(0)}%`;
          chip.append(jump, label);
          els.instrumentDetections.append(chip);
        });
        if (instruments.detections.length > 80) {
          const more = document.createElement("span");
          more.className = "analysis-disclaimer";
          more.textContent = `Showing first 80 of ${instruments.detections.length} detections.`;
          els.instrumentDetections.append(more);
        }
      }
    }

    els.analysisResults.hidden = !result.blood && !result.summary && !result.instruments;
    if (warnings.length) {
      setAnalysisStatus(`Some analyses could not run: ${warnings.map((warning) => `${warning.feature}: ${warning.message}`).join("; ")}`, "error");
    } else {
      setAnalysisStatus("Analysis complete. Review the results, then add suggested cuts to your edit.", "success");
    }
  }

  async function analyzeVideo() {
    if (!state.file || state.analyzing || !state.apiOnline) return;
    const analyses = [];
    if (els.analysisBlood.checked) analyses.push("blood");
    if (els.analysisInstruments.checked) analyses.push("instruments");
    if (els.analysisSummary.checked) analyses.push("summary");
    if (!analyses.length) {
      setAnalysisStatus("Select at least one analysis.", "error");
      return;
    }

    state.analyzing = true;
    state.analysis = null;
    els.file.disabled = true;
    els.analysisResults.hidden = true;
    els.analysisProgress.hidden = false;
    els.analysisProgressBar.value = 0;
    els.analysisPercent.textContent = "0%";
    els.analysisStage.textContent = "Uploading video…";
    setAnalysisStatus("Uploading video to the analysis server. Keep this tab open.");
    updateAnalysisButton();

    const form = new FormData();
    form.append("video", state.file);
    form.append("analyses_json", JSON.stringify(analyses));
    form.append("sample_interval_seconds", String(Number(els.sampleInterval.value) || 2));
    form.append("blood_threshold_percent", String(Number(els.bloodThreshold.value) || 15));
    form.append("summary_percent", String(Number(els.summaryPercent.value) || 20));

    try {
      const startResponse = await fetch(`${apiBaseUrl}/api/analyze`, { method: "POST", body: form });
      if (!startResponse.ok) {
        let message = `Could not start analysis (${startResponse.status}).`;
        try {
          const error = await startResponse.json();
          if (error.detail) message = error.detail;
        } catch (_) { /* Keep the HTTP status message. */ }
        throw new Error(message);
      }
      const { job_id: jobId } = await startResponse.json();
      let job;
      do {
        await new Promise((resolve) => window.setTimeout(resolve, 2500));
        const jobResponse = await fetch(`${apiBaseUrl}/api/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (!jobResponse.ok) throw new Error("The analysis job could not be found. It may have expired or the server restarted.");
        job = await jobResponse.json();
        els.analysisProgressBar.value = job.progress || 0;
        els.analysisPercent.textContent = `${job.progress || 0}%`;
        els.analysisStage.textContent = job.stage || "Analyzing video…";
      } while (["queued", "receiving", "running"].includes(job.status));

      if (job.status !== "completed") throw new Error(job.error || "Analysis failed.");
      renderAnalysisResults(job.result || {}, job.warnings || []);
    } catch (error) {
      setAnalysisStatus(error.message || "Video analysis failed.", "error");
    } finally {
      state.analyzing = false;
      els.file.disabled = false;
      els.analysisProgress.hidden = true;
      updateAnalysisButton();
    }
  }

  els.file.addEventListener("change", () => loadVideo(els.file.files?.[0] || null));
  els.preview.addEventListener("loadedmetadata", () => {
    if (!Number.isFinite(els.preview.duration) || els.preview.duration <= 0) {
      setStatus("The browser could not read this video's duration.", "error");
      return;
    }
    state.duration = els.preview.duration;
    state.end = state.duration;
    const maxValue = String(state.duration);
    [els.startRange, els.endRange].forEach((input) => {
      input.max = maxValue;
      input.step = state.duration < 1 ? "0.01" : "0.1";
    });
    [els.startTime, els.endTime].forEach((input) => {
      input.max = maxValue;
      input.step = state.duration < 1 ? "0.01" : "0.1";
    });
    els.duration.textContent = formatTime(state.duration);
    enableEditor();
    setSelection(0, state.duration);
    setStatus("Choose a section and add it to your edit.");
    setAnalysisStatus("Choose one or more analyses, then click Analyze video.");
    updateExportButton();
    updateAnalysisButton();
  });
  els.preview.addEventListener("error", () => {
    setStatus("The browser cannot preview this format. Try an MP4 video.", "error");
  });
  els.startRange.addEventListener("input", () => setSelection(els.startRange.value, state.end, "start"));
  els.endRange.addEventListener("input", () => setSelection(state.start, els.endRange.value, "end"));
  els.startTime.addEventListener("change", () => setSelection(els.startTime.value, state.end, "start"));
  els.endTime.addEventListener("change", () => setSelection(state.start, els.endTime.value, "end"));
  els.markIn.addEventListener("click", () => setSelection(els.preview.currentTime, state.end, "start"));
  els.markOut.addEventListener("click", () => setSelection(state.start, els.preview.currentTime, "end"));
  els.addClip.addEventListener("click", () => {
    if (state.end <= state.start) return;
    state.clips.push({ start: Number(state.start.toFixed(3)), end: Number(state.end.toFixed(3)) });
    renderClips();
    setStatus(`${state.clips.length} ${state.clips.length === 1 ? "clip" : "clips"} in your edit.`);
  });
  els.export.addEventListener("click", exportEdit);
  els.analyze.addEventListener("click", analyzeVideo);
  [els.analysisBlood, els.analysisInstruments, els.analysisSummary].forEach((input) => {
    input.addEventListener("change", updateAnalysisButton);
  });
  els.addBloodClips.addEventListener("click", () => {
    addSegments(state.analysis?.blood?.suggested_segments, "red-area intervals");
  });
  els.addSummaryClips.addEventListener("click", () => {
    addSegments(state.analysis?.summary?.suggested_segments, "summary cuts");
  });
  window.addEventListener("resize", () => {
    if (state.analysis?.blood && !els.bloodResults.hidden) drawBloodChart(state.analysis.blood);
  });
  window.addEventListener("beforeunload", () => {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  });

  checkApi();
  window.setInterval(checkApi, 30_000);
})();

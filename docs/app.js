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
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/api/health`, { cache: "no-store" });
      const health = await response.json();
      state.apiOnline = response.ok && health.ffmpeg_available === true;
      els.connection.className = `connection ${state.apiOnline ? "online" : "offline"}`;
      els.connectionLabel.textContent = state.apiOnline ? "Processing server connected" : "FFmpeg is unavailable";
    } catch (_) {
      state.apiOnline = false;
      els.connection.className = "connection offline";
      els.connectionLabel.textContent = "Processing server unavailable";
    }
    updateExportButton();
  }

  function loadVideo(file) {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.file = file;
    state.clips = [];
    state.duration = 0;
    state.start = 0;
    state.end = 0;
    renderClips();
    disableEditor();
    els.fileName.textContent = file ? file.name : "No video selected";
    els.preview.hidden = true;
    els.empty.hidden = false;
    if (!file) {
      els.duration.textContent = "--:--";
      els.videoTip.textContent = "Select a file to load its timeline.";
      updateExportButton();
      return;
    }

    state.objectUrl = URL.createObjectURL(file);
    els.preview.src = state.objectUrl;
    els.preview.hidden = false;
    els.empty.hidden = true;
    els.videoTip.textContent = "The video remains in your browser until you export your edit.";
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
    updateExportButton();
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
  window.addEventListener("beforeunload", () => {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  });

  checkApi();
  window.setInterval(checkApi, 30_000);
})();

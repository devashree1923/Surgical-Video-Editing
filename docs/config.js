(() => {
  const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  window.SURGICAL_EDITOR_CONFIG = {
    // After deploying the API, put its base URL here, without a trailing slash.
    apiBaseUrl: isLocal ? "http://127.0.0.1:8000" : "https://surgical-video-editor-api.onrender.com",
  };
})();

# Surgical Video Editor

A browser-based, multi-clip video editor. Load a source video, mark in and out points, arrange selected sections, and export them together as an MP4.

The web version has a static browser interface in `docs/` and a Python/FFmpeg API in `backend/`. GitHub Pages hosts the interface; the API must run on a separate server. The old Tkinter desktop application remains in `app.py`.

## Run locally

Install FFmpeg and make sure both `ffmpeg` and `ffprobe` are on your `PATH`. Then, from the repository root:

```powershell
py -3.12 -m pip install -r backend/requirements.txt
py -3.12 -m uvicorn main:app --app-dir backend --reload --port 8000
```

In a second terminal, serve the Pages files:

```powershell
py -3.12 -m http.server 8080 --directory docs
```

Open <http://localhost:8080>. The local API URL is already configured in `docs/config.js`.

## Deploy the browser interface to GitHub Pages

1. Push the repository to GitHub.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**.
4. Select branch `main` and folder `/docs`, then save.

GitHub Pages publishes the static interface at `https://devashree1923.github.io/Surgical-Video-Editing/`.

## Deploy the video API

The API needs a container host that can run Docker and FFmpeg. Build it from the `backend/` directory using `backend/Dockerfile`. Set these environment variables on the host:

| Variable | Value |
| --- | --- |
| `CORS_ORIGINS` | `https://devashree1923.github.io` |
| `MAX_UPLOAD_BYTES` | Maximum input size in bytes; defaults to 2 GiB |
| `MAX_SEGMENTS` | Maximum selected clips per export; defaults to 100 |
| `PROCESS_TIMEOUT_SECONDS` | Per-clip FFmpeg timeout; defaults to 1800 seconds |

After the API host gives you an HTTPS URL, put its base URL in `docs/config.js` as `apiBaseUrl`, commit, and push. For example:

```js
apiBaseUrl: "https://your-video-api.example.com",
```

The web page checks `/api/health` when it opens. The API receives the source only when you export, stores work in a temporary directory, and removes that directory after returning the MP4.

## Current web features

- Local video preview and duration display.
- In/out selection with sliders, time fields, or the current playhead.
- Multiple clips with reorder and remove controls.
- MP4 export through FFmpeg.

The existing Tkinter app's automatic summarization and analysis modules have not yet been ported to the web API.

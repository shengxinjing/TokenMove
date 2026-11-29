# Third-Party Notices

This project includes or distributes the following third-party software and model assets for local, offline execution.

## `@mediapipe/tasks-vision`

- **Version**: `0.10.21` (pinned exact version)
- **Copyright**: Google LLC
- **License**: Apache License, Version 2.0
- **Note**: Version `0.10.21` is intentionally pinned. Newer `1.x` bundles include an outbound usage logger targeting `odml.pa.googleapis.com` and are disallowed here. In addition, the Studio HTML Content-Security-Policy enforces `connect-src 'self'` to block all non-local network connections.

## MediaPipe Pose Landmarker Lite Model (`pose_landmarker_lite.task`)

- **Source URL**: `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`
- **File Path**: `src/studio/public/models/pose_landmarker_lite.task`
- **Expected Size**: `5,777,746` bytes
- **SHA-256**: `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`
- **License**: Apache License, Version 2.0

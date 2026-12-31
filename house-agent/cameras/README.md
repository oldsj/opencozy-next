# Drawn cameras

From this folder with Node 24, npm, curl, shasum, tar and a monospace font, run
`./install.sh && nice -n 15 node watch.mjs`. Stop with Ctrl-C. The installer checks
the [v1.11.0 release](https://github.com/AlexxIT/go2rtc/releases/tag/v1.11.0)
for Apple silicon or Linux x86-64 against the SHA-256 in the script.
Run `node check.mjs` in another terminal to check access and a 4K frame.

Only for synthetic data on a trusted machine. No sign-in. The screen talks only to
the agent. The agent checks its camera list and PIN rule on every request, then
makes a fresh GET to the guard at `http://127.0.0.1:7240`.

| Screen | Guard and private go2rtc path | Response |
| --- | --- | --- |
| /house/cameras/NAME/still.jpg | /api/frame.jpeg?src=NAME | image/jpeg |
| /house/cameras/NAME/live | /api/stream.mjpeg?src=NAME | multipart/x-mixed-replace; boundary=frame |

Use garden-gate, pond, shed and front-step at 640 × 360. The same gate at
3840 × 2160 is garden-gate-4k for local load checks only. The den drawing
exists in scenes.mjs but both listeners refuse it with 403 pin_needed.
Never turn a page parameter into an upstream URL. Match a known name and
construct the whole path. Send no caller headers, follow no redirects and
discard upstream errors. Return no-store, preserve the full content type,
flush each part and cancel on disconnect. Reject empty or stalled replies.

## Why the guard exists

[Module startup](https://github.com/AlexxIT/go2rtc/blob/v1.11.0/main.go)
and [path filtering](https://github.com/AlexxIT/go2rtc/blob/v1.11.0/internal/api/api.go)
allow a small configuration. watch.mjs starts one process with only api, http
and mjpeg enabled and two paths on a Unix socket in a private directory.
No TCP listener in go2rtc, RTSP server, web page, WebSocket, exec, echo or
FFmpeg module. Only the guard and the drawing server (127.0.0.1:7241) listen
on TCP. No frame timer runs without a source reader.

Path filtering alone misses two things in the [JPEG handlers](https://github.com/AlexxIT/go2rtc/blob/v1.11.0/internal/mjpeg/mjpeg.go).
The still handler uses [GetOrPatch](https://github.com/AlexxIT/go2rtc/blob/v1.11.0/internal/streams/streams.go),
which can create or change streams. The live handler accepts uploads by POST.
Only exact, predefined GET targets cross the socket, and none from a page
in a browser. Keep the socket private.
Stay with JPEG inputs because H.264/H.265 snapshots can invoke a converter.
Keep /api/streams, /api/config, /api/log, /api/restart, /api/exit, /api/ws
and all other paths closed. They can expose settings, change sources, control
the process or open additional protocols. See [upstream security guidance](https://github.com/AlexxIT/go2rtc/blob/v1.11.0/README.md#security).

## Playback

Use one same-origin img for live motion JPEG. Keep the grid on staggered stills
every three seconds. Clear images and stop requests on hide, loss of access,
silence or error. A multipart img can freeze without an error. Require a
server-side frame deadline and use individual timed stills when the page must
verify freshness. Remove expired pictures even if the next request hangs.

| Choice | Delay and cost | Transport and strict page policy |
| --- | --- | --- |
| Individual JPEG | Up to one refresh interval plus transfer. Little work at low rates | One HTTP port, img-src 'self' |
| [Motion JPEG](https://github.com/AlexxIT/go2rtc/tree/v1.11.0/internal/mjpeg) | A frame every 200 ms here. Browser may buffer a frame. More bytes and decoding than compressed video, no audio | Same image policy, one continuous HTTP response |
| [Progressive MP4](https://github.com/AlexxIT/go2rtc/tree/v1.11.0/internal/mp4) | Slow startup, cheap H.264 passthrough. Handler can redirect Safari to HLS | One HTTP port, media-src 'self' |
| [HLS](https://github.com/AlexxIT/go2rtc/tree/v1.11.0/internal/hls) | Segment buffering adds seconds, cheap passthrough. Upstream warns of player differences | One HTTP port, authorize and rewrite playlists and segments. Native playback uses media-src 'self' |
| MSE over WebSocket | Low delay with compressed video, player code must manage buffers | Same port with upgrade, permitted socket in connect-src, typically blob: in media-src and local script |
| [WebRTC](https://github.com/AlexxIT/go2rtc/tree/v1.11.0/internal/webrtc) | Very low delay, extra peer setup and encryption | Allow signaling under connect-src. ICE media needs separate connectivity beyond the HTTP proxy |

Chrome 159 on a large screen is the best fit for this JPEG feed. In headless
Chrome through a temporary same-origin proxy with default-src 'none' and
img-src 'self', two samples of the 640-wide pond differed 1.5 seconds apart.
Only this playback path was tried. With compressed cameras consider MSE for
Chrome if the policy allows it.

For iPhone and iPad WKWebView start with timed JPEGs until multipart is
verified. For longer H.264 viewing try [native HLS](https://developer.apple.com/streaming/)
if delay is acceptable. Set [inline playback](https://developer.apple.com/documentation/webkit/wkwebviewconfiguration/allowsinlinemediaplayback)
and playsinline. On old Android WebView prefer small timed JPEGs, then test
multipart on the actual tablet. [Android codec support](https://developer.android.com/media/platform/supported-formats)
doesn't guarantee WebView playback, and [media may require a tap](https://developer.android.com/reference/android/webkit/WebSettings#setMediaPlaybackRequiresUserGesture(boolean)).
Both WebViews are documentation only.

## Cost on one machine

M1 Max, software drawings, no browser or outer agent counted. Sampled combined
Node and go2rtc process CPU time and resident memory with ps. A small computer
may take longer. These numbers include generating JPEGs and exclude converting
compressed camera footage.

| Work | CPU seconds / elapsed seconds | Share of one core | Highest sampled combined RSS |
| --- | --- | --- | --- |
| 20 staggered stills, five per round, 0.6 s sleep between requests | 0.12 / 15 | 0.8% | 168 MiB |
| One gate live at 5 frames/s | 0.18 / 12 | 1.5% | 174 MiB |
| Idle after disconnect | 0.00 / 6 | Below measurement resolution | 174 MiB |

Pond filled the fifth slot to keep den closed. Live delivered 812,558 bytes
in 12 seconds, about 0.54 Mbit/s. First byte in 3 ms on loopback excludes
display buffering. After disconnect only the two listeners remained on TCP.
Memory stays allocated while the service waits. Stop the launcher to reclaim it.

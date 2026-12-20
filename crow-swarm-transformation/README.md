# CORVID: Live Crow Transformation

Stand in front of your webcam. Your eyes ignite red, crows gather around you, your body breaks into
feathers, becomes a swarm that scatters across the screen, then the crows return and rebuild you.
Fully reversible, running live in the browser.

An original effect. Not affiliated with any film, anime or game.

## v2 changes (anime look)

- **Flat black crow silhouettes**, smaller and far more numerous (up to 700 on HIGH), instead of lit 3D birds.
- **Hand seal trigger**: hold index + middle fingers up (ring and pinky curled) for about half a second to transform;
  seal again to bring the crows back (or wait 5 s in the swarm and they return on their own).
  Toggle with HAND SEAL: ON/OFF. Detection is `is_two_finger_seal()` in `app.py` (finger "extended" threshold is the 1.2 ratio).
  The GESTURE readout shows what the camera sees: `NO HAND`, `HAND UUDD` (U = finger up, D = down, order index,
  middle, ring, pinky) or `SEAL`. You need `UUDD` with the two fingers together. Hold it for about half a second,
  then lower your hand: the next seal only fires after a release, and the crows come back only after at least
  1.5 s in the swarm.
- **CAPTURE EMPTY ROOM**: press it, step out of frame for the 3 s countdown, and that frame becomes the background
  the body dissolves into. Press again to go back to automatic learning.
- **Brighter red grade** and a faster dissolve (about 4.5 s instead of 9 s).
- **Anime pass (v3)**: three-tomoe Sharingan that spins on your eyes, manga speed lines and a partial impact-frame
  inversion at the burst, a black ink contour around you, a Tsukuyomi black moon, cinematic letterbox bars, a kanji title
  card (烏分身 / KARASU BUNSHIN), cel-shaded crows with a hard highlight and thin red rim, and a posterize filter on the
  video (toggle: ANIME LOOK). All 2D effects live in `static/js/anime.js`.
- Not possible in a browser: the virtual camera from the original desktop app (needs `pyvirtualcam` in a local Python app).

## Default look (v3.2)

By default the room keeps its natural colours: red glows only from the four corners and the only effect on you is the
Sharingan in your eyes. The extra anime effects (posterize filter, ink outline, speed lines, kanji title, black moon,
letterbox bars, eye glow) are off until you press **ANIME LOOK: OFF** to turn them on.

## How it works

```
Browser                                           Python (Flask)
getUserMedia webcam ──(384px JPEG, ~10-15/s)──►  MediaPipe Selfie Segmentation (+ Pose for eyes)
2D canvas: video + dissolve + red grade  ◄──────  grayscale person mask (PNG) + metadata
WebGL (Three.js): 3D crows + feathers on top
```

The browser owns the camera, so it works in **GitHub Codespaces** (Python can't reach a camera there).
Only small frames travel to the server.

| Stage | Button | What happens |
|---|---|---|
| Live | START CAMERA | Mirrored webcam, body + segmentation status |
| Red-eye | ACTIVATE RED-EYE MODE | Dark red grade, glowing eyes (MediaPipe Pose), aura, embers |
| Summon | SUMMON CROWS | 3D crows fade in and orbit you at different speeds/directions |
| Dissolve | TRANSFORM | Your real pixels are replaced by the learned background, shedding feathers; crows spawn from the gaps |
| Swarm | (automatic) | Body gone, crows burst out, screen shake + flash, crows roam the screen |
| Reform | REFORM BODY | Crows converge, feathers fly back to the body, live video returns |
| | RESET / STOP CAMERA | Clear everything / release the camera |

## Setup: GitHub Codespaces

1. Upload/extract this folder in a Codespace (or push it to a repo and open it in Codespaces).
   The included `.devcontainer` installs everything automatically. If it does not, run:
   ```bash
   bash setup.sh
   ```
2. Start the server:
   ```bash
   ./run.sh
   ```
   (or manually: `source .venv/bin/activate && python app.py`)
3. Open the **PORTS** tab, find port **5000**, click the globe icon (Open in Browser).
   If it is *Private*, only you can open it, which is what you want.
4. Click **START CAMERA** and choose **Allow** in the browser prompt.

Codespaces URLs are https, which browsers require for camera access.

## Setup: local Windows

Install Python 3.12 from python.org (tick "Add to PATH"), then in PowerShell in this folder:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
python app.py
```
Open http://127.0.0.1:5000 in Chrome or Edge and allow the camera. (If script execution is blocked:
`Set-ExecutionPolicy -Scope Process Bypass`.)

macOS/Linux: `bash setup.sh && ./run.sh`.

## Testing the full transformation

1. START CAMERA. Wait for `BODY: DETECTED` and `SEGMENTATION: ACTIVE`.
2. For the cleanest result, step out of frame for about 2 seconds so the app learns the room behind you, then step back in.
3. ACTIVATE RED-EYE MODE, then SUMMON CROWS, then TRANSFORM (about 9 s of dissolve, then the burst), then REFORM BODY.
4. Reset any time with RESET.

## Honest limitations

- **Crows are procedural 3D models, not photoreal assets.** Each is a lit, instanced mesh (body, head, beak,
  tail, two feathered wings) with vertex-shader wing flapping, rim lighting and depth haze. No external
  model files are required or bundled. `static/models/` is empty on purpose. For true photoreal birds you would
  add a licensed, animated, low-poly `.glb` crow and swap it into `crowSystem.js` (not done here).
- **Not film VFX.** Motion blur is a cheap trail effect, shadows are not cast onto you, there is no depth of
  field or volumetrics, and the "atmosphere" is a colour grade, aura, embers and vignette.
- **Body dissolve uses a learned background plate** (pixels you never cover). If you stay in place from the
  first frame, the revealed area is a flat average colour until you move aside.
- **The mask lags the video by roughly 80-200 ms** (network + model). Fast movement during the dissolve can
  show a slightly stale edge.
- Segmentation quality depends on lighting, clothing and background. Eye glow uses MediaPipe Pose;
  if eyes aren't found it estimates the position from your head and shoulders.
- I could not run a real browser or GPU in the build environment. Python, the API, the effect logic
  and JavaScript syntax were tested headlessly. GLSL shaders and visuals are untested on a real GPU; if something
  looks off, check the browser console and tell me what it shows.

## Hardware

| Setup | Expect |
|---|---|
| Laptop with integrated GPU from the last ~5 years, 4+ CPU cores, Chrome/Edge | HIGH or MEDIUM, often 30+ FPS |
| Older laptop / no hardware WebGL (software rendering) | auto-LOW (90 crows), maybe 10-20 FPS |
| Codespaces | Server only needs a CPU for segmentation (~30-100 ms/frame). Rendering runs on **your** machine's GPU. |

The app drops quality automatically (HIGH → MEDIUM → LOW) if FPS stays under 22 for 3 seconds. 30 FPS is not guaranteed.

## Troubleshooting

| Problem | Fix |
|---|---|
| Camera blocked | Click the camera/lock icon in the address bar, set Camera to Allow, reload |
| "Camera API unavailable" | Use the https Codespaces URL or `http://localhost:5000` (not a plain-http LAN IP) |
| Port 5000 not listed | Server not running; run `./run.sh`. Or Ports tab, **Add port**, 5000 |
| Page loads but is blank / `Failed to load module` | Hard-refresh (Ctrl+Shift+R). Make sure `static/vendor/three.module.js` exists |
| `libGL.so.1` / `libglib` error | `sudo apt-get install -y libgl1 libglib2.0-0` |
| `ImportError` / mediapipe version problems | Use Python **3.12** and `pip install -r requirements.txt` in a fresh `.venv` |
| SEGMENTATION shows ERROR | Check the terminal running `app.py`; try `curl localhost:5000/health` |
| Low FPS | Close other tabs; use Chrome/Edge with hardware acceleration on; the app lowers quality by itself |
| Eyes glow in the wrong spot | Face the camera, add front light; Pose needs your face visible |
| Port busy | `PORT=5001 python app.py` |

## Project layout

```
app.py                  Flask + MediaPipe backend (/ , /process, /health)
requirements.txt        Python deps
setup.sh / run.sh       one-command setup and run
.devcontainer/          Codespaces auto-setup + port 5000 forwarding
templates/index.html    UI
static/css/style.css    dark crimson UI
static/js/main.js       orchestration, UI, adaptive quality
static/js/camera.js     webcam + frame→backend→mask loop
static/js/compositor.js 2D layer: dissolve, background plate, eyes, aura, grade
static/js/crowSystem.js 3D crow geometry, shaders, swarm steering
static/js/particleSystem.js GPU-instanced feathers with pooled physics
static/js/transformation.js stage state machine
static/vendor/          Three.js r160 (MIT, bundled, no CDN needed)
```

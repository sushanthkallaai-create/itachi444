"""CORVID - live crow swarm transformation: backend.

The browser owns the webcam (works in GitHub Codespaces, where Python cannot
reach a camera). It sends small JPEG frames here; this server returns a person
mask (grayscale PNG) plus metadata (eye positions, body-detected flag) in the
X-Meta response header.
"""
import json
import mimetypes
import os
import threading
import time

import cv2
import mediapipe as mp
import numpy as np
from flask import Flask, Response, jsonify, render_template, request

# Windows can map .js to text/plain, which breaks ES modules in the browser.
mimetypes.add_type("text/javascript", ".js")

app = Flask(__name__)
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024

MAX_WIDTH = 480

_selfie = mp.solutions.selfie_segmentation.SelfieSegmentation(model_selection=1)
# MediaPipe graphs are not thread-safe; Flask is threaded.
_lock = threading.Lock()
_pose = None
_pose_failed = False
_hands = None
_hands_failed = False


def _get_pose():
    """Create MediaPipe Pose lazily. model_complexity=1 ships inside the wheel
    (complexity 0 would try to download weights). If it cannot start, the
    client falls back to estimating the eye position from the body mask."""
    global _pose, _pose_failed
    if _pose is None and not _pose_failed:
        try:
            _pose = mp.solutions.pose.Pose(
                static_image_mode=False,
                model_complexity=1,
                smooth_landmarks=True,
                min_detection_confidence=0.5,
                min_tracking_confidence=0.5,
            )
        except Exception as exc:  # noqa: BLE001
            _pose_failed = True
            print(f"[corvid] Pose unavailable, using mask-based eye estimate: {exc}")
    return _pose


def _get_hands():
    """MediaPipe Hands, created lazily. Falls back to full model if lite is missing."""
    global _hands, _hands_failed
    if _hands is None and not _hands_failed:
        for complexity in (0, 1):
            try:
                _hands = mp.solutions.hands.Hands(
                    static_image_mode=False,
                    max_num_hands=2,
                    model_complexity=complexity,
                    min_detection_confidence=0.4,
                    min_tracking_confidence=0.4,
                )
                break
            except Exception as exc:  # noqa: BLE001
                print(f"[corvid] Hands model_complexity={complexity} failed: {exc}")
        if _hands is None:
            _hands_failed = True
    return _hands


def _dist(a, b):
    return ((a.x - b.x) ** 2 + (a.y - b.y) ** 2) ** 0.5


def finger_states(lm):
    """Return (index, middle, ring, pinky) as True when extended.

    Orientation independent: a finger counts as extended when its tip is much
    farther from the wrist than its PIP joint.
    """
    wrist = lm[0]

    def ratio(tip, pip):
        return _dist(lm[tip], wrist) / (_dist(lm[pip], wrist) or 1e-6)

    return (ratio(8, 6) > 1.2, ratio(12, 10) > 1.2, ratio(16, 14) > 1.2, ratio(20, 18) > 1.2)


def is_two_finger_seal(lm):
    """Index + middle extended and together, ring + pinky curled."""
    idx, mid, ring, pinky = finger_states(lm)
    palm = _dist(lm[0], lm[9]) or 1e-6
    together = _dist(lm[8], lm[12]) < 0.75 * palm
    return bool(idx and mid and not ring and not pinky and together)


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/health")
def health():
    return jsonify(ok=True, mediapipe=mp.__version__, opencv=cv2.__version__)


def _error(message, status):
    return jsonify(error=message), status


@app.post("/process")
def process():
    t0 = time.perf_counter()
    data = request.get_data()
    if not data:
        return _error("Empty frame", 400)

    frame = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        return _error("Could not decode frame", 400)

    h, w = frame.shape[:2]
    if w > MAX_WIDTH:
        frame = cv2.resize(
            frame, (MAX_WIDTH, max(1, round(h * MAX_WIDTH / w))), interpolation=cv2.INTER_AREA
        )
        h, w = frame.shape[:2]

    want_pose = request.args.get("pose") == "1"
    want_hands = request.args.get("hands") == "1"
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

    try:
        with _lock:
            seg = _selfie.process(rgb)
            pose_model = _get_pose() if want_pose else None
            pose = pose_model.process(rgb) if pose_model is not None else None
            hands_model = _get_hands() if want_hands else None
            hand_res = hands_model.process(rgb) if hands_model is not None else None
    except Exception as exc:  # noqa: BLE001 - report any model failure to the client
        return _error(f"Model error: {exc}", 500)

    if seg.segmentation_mask is None:
        return _error("No segmentation result", 500)

    mask = cv2.GaussianBlur(seg.segmentation_mask, (0, 0), 1.2)
    alpha = np.clip((mask - 0.15) / 0.70, 0.0, 1.0)
    body_fraction = float((alpha > 0.5).mean())

    eyes = None
    if pose is not None and pose.pose_landmarks:
        lm = pose.pose_landmarks.landmark
        pair = [lm[2], lm[5]]  # left eye, right eye
        if all(p.visibility > 0.5 for p in pair):
            eyes = [[float(p.x), float(p.y)] for p in pair]

    seal = False
    hands_seen = 0
    fingers = ""
    if hand_res is not None and hand_res.multi_hand_landmarks:
        hands_seen = len(hand_res.multi_hand_landmarks)
        seal = any(is_two_finger_seal(h.landmark) for h in hand_res.multi_hand_landmarks)
        # Finger pattern of the first hand, e.g. "UUDD" = index+middle up, ring+pinky down.
        fingers = "".join("U" if f else "D" for f in finger_states(hand_res.multi_hand_landmarks[0].landmark))

    ok, png = cv2.imencode(
        ".png", (alpha * 255).astype(np.uint8), [cv2.IMWRITE_PNG_COMPRESSION, 1]
    )
    if not ok:
        return _error("Could not encode mask", 500)

    meta = {
        "w": int(w),
        "h": int(h),
        "body": body_fraction > 0.02,
        "bodyFraction": round(body_fraction, 4),
        "eyes": eyes,
        "seal": seal,
        "hands": hands_seen,
        "fingers": fingers,
        "handsOk": (not want_hands) or (hands_model is not None),
        "ms": round((time.perf_counter() - t0) * 1000, 1),
    }
    resp = Response(png.tobytes(), mimetype="image/png")
    resp.headers["X-Meta"] = json.dumps(meta)
    resp.headers["Cache-Control"] = "no-store"
    return resp


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    print(f"CORVID running on http://127.0.0.1:{port}  (Codespaces: open the forwarded port 5000)")
    app.run(host="0.0.0.0", port=port, debug=False, threaded=True)

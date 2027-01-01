"""Small drawing and timing kit. Coordinates are 1280x720, drawn at 2x and reduced."""
import functools
from PIL import Image, ImageDraw, ImageFont

W, H, FPS, S = 1280, 720, 30, 2
CAPTION_TOP = 628
PAPER, CARD, INK, SOFT, RULE = "#F6F4EF", "#FFFFFF", "#1B1F2A", "#5B6170", "#D8D4CA"
INDIGO, TEAL, EMBER, NIGHT = "#4551D6", "#0B7A70", "#C2481C", "#171B26"
INDIGO_L, TEAL_L, EMBER_L = "#E6E8FB", "#DDF1EE", "#FBE6DD"

FONTS = {
    "r": "/usr/share/fonts/opentype/inter/Inter-Medium.otf",
    "b": "/usr/share/fonts/opentype/inter/Inter-Bold.otf",
    "s": "/usr/share/fonts/opentype/inter/Inter-SemiBold.otf",
    "d": "/usr/share/fonts/opentype/inter/InterDisplay-Bold.otf",
    "m": "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
}


@functools.lru_cache(None)
def font(face, size):
    return ImageFont.truetype(FONTS[face], round(size * S))


def rgb(c):
    return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(rgb(a), rgb(b)))


def width(text, face, size):
    return font(face, size).getlength(text) / S


def wrap(text, face, size, limit):
    lines = [""]
    for word in text.split():
        trial = (lines[-1] + " " + word).strip()
        if lines[-1] and width(trial, face, size) > limit:
            lines.append(word)
        else:
            lines[-1] = trial
    return lines


class Scene:
    """draw(k) paints a scene. captions set its length: 15 characters a second, 2.6 s minimum."""

    def __init__(self, name, draw, captions, hold=0.5):
        self.name, self.draw, self.captions, self.cues = name, draw, captions, []
        t = 0.25
        for text in captions:
            length = max(2.6, len(text) / 15)
            self.cues.append((round(t, 2), round(t + length, 2), text))
            t += length + 0.12
        self.length = round((t + hold) * FPS) / FPS


class Canvas:
    """One frame. With probe=True nothing is painted, but timing and layout are recorded."""

    def __init__(self, scene, t, probe=False):
        self.scene, self.t, self.probe = scene, t, probe
        self.state, self.boxes, self.problems = [], [], []
        if not probe:
            self.im = Image.new("RGB", (W * S, H * S), PAPER)
            self.d = ImageDraw.Draw(self.im)

    # Timing: eased 0..1 progress, counted from the start of a caption.
    def p(self, cue=0, delay=0.0, dur=0.5):
        x = (self.t - self.scene.cues[cue][0] - delay) / dur
        x = max(0.0, min(1.0, x))
        x = round(1 - (1 - x) ** 3, 4)
        self.state.append(x)
        return x

    def text(self, x, y, s, size=22, color=INK, face="r", a=1.0, anchor="la", maxw=None, on=PAPER):
        """Alpha is a blend towards the colour named by on."""
        if a <= 0:
            return
        w = width(s, face, size)
        if maxw and w > maxw:
            self.problems.append(f"too wide by {w - maxw:.0f}: {s!r}")
        left = x - {"l": 0, "m": w / 2, "r": w}[anchor[0]]
        top = y - {"a": 0, "m": size * .6}[anchor[1]]
        self.boxes.append((left, top, left + w, top + size * 1.15, s))
        if not self.probe:
            self.d.text((x * S, y * S), s, font=font(face, size), fill=mix(on, color, a) if a < 1 else color, anchor=anchor)

    def para(self, x, y, s, size, maxw, lead=1.4, **kw):
        for i, line in enumerate(wrap(s, kw.get("face", "r"), size, maxw)):
            self.text(x, y + i * size * lead, line, size, **kw)

    def box(self, x, y, w, h, fill=CARD, line=RULE, r=12, lw=1.5, a=1.0, on=PAPER):
        if self.probe or a <= 0 or w <= 0 or h <= 0:
            return
        blend = lambda c: None if c is None else mix(on, c, a)
        r = min(r, w / 2, h / 2)
        self.d.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S], r * S, blend(fill), blend(line), round(lw * S) if line else 0)

    def line(self, pts, color=SOFT, lw=2, a=1.0, on=PAPER):
        if not self.probe and a > 0:
            self.d.line([(x * S, y * S) for x, y in pts], mix(on, color, a), round(lw * S), "curve")

    def dot(self, x, y, r, color, a=1.0, on=PAPER):
        if not self.probe and a > 0:
            self.d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], mix(on, color, a))

    def arrow(self, x1, y1, x2, y2, color=SOFT, p=1.0, lw=2.5):
        """Grows from start to end as p goes 0 to 1."""
        if self.probe or p <= 0.02:
            return
        x, y = x1 + (x2 - x1) * p, y1 + (y2 - y1) * p
        n = max(1e-6, ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** .5)
        ux, uy = (x2 - x1) / n, (y2 - y1) / n
        self.line([(x1, y1), (x - ux * 8, y - uy * 8)], color, lw)
        self.d.polygon([(q * S, r * S) for q, r in [(x, y), (x - ux * 12 - uy * 6, y - uy * 12 + ux * 6), (x - ux * 12 + uy * 6, y - uy * 12 - ux * 6)]], color)

    def title(self, kicker, s, color=INDIGO):
        self.text(64, 40, kicker, 18, color, "b")
        self.text(64, 64, s, 38, INK, "d", maxw=1152)

    def note(self, s):
        """Source or scope line, always in the same place."""
        self.text(64, 596, s, 18, SOFT, maxw=1152)

    def panel(self, x, y, w, h, label=None):
        self.box(x, y, w, h, NIGHT, None, 12)
        if label:
            self.text(x + 22, y + 11, label, 18, "#9AA3B8", on=NIGHT, maxw=w - 44)

    def mono(self, x, y, s, size=19, color="#E8EBF4", a=1.0, maxw=None):
        self.text(x, y + 7, s, size, color, "m", a, maxw=maxw, on=NIGHT)

    def caption(self):
        cue = next((c for c in self.scene.cues if c[0] <= self.t < c[1]), None)
        self.state.append(cue)
        if not self.probe:
            self.d.rectangle([0, CAPTION_TOP * S, W * S, H * S], NIGHT)
        if cue:
            lines = wrap(cue[2], "s", 27, 1090)
            limit = 1090  # balance two-line captions, so no word is left alone
            while len(lines) == 2 and len(wrap(cue[2], "s", 27, limit - 10)) == 2:
                limit -= 10
                lines = wrap(cue[2], "s", 27, limit)
            if len(lines) > 2:
                self.problems.append("caption over two lines: " + cue[2])
            for i, s in enumerate(lines):
                if not self.probe:
                    y = CAPTION_TOP + 46 + (i - (len(lines) - 1) / 2) * 36
                    self.d.text((W / 2 * S, y * S), s, font=font("s", 27), fill="#FFFFFF", anchor="mm")

    def finish(self):
        return self.im.resize((W, H), Image.LANCZOS)


def paint(scene, t, probe=False):
    k = Canvas(scene, t, probe)
    scene.draw(k)
    k.caption()
    return k


def layout_problems(k):
    """Text outside the safe area, under the captions, or on top of other text."""
    out = list(k.problems)
    for i, (l, t, r, b, s) in enumerate(k.boxes):
        if l < 40 or r > W - 40 or t < 24 or b > CAPTION_TOP - 4:
            out.append(f"outside safe area: {s!r}")
        for l2, t2, r2, b2, s2 in k.boxes[:i]:
            if min(r, r2) - max(l, l2) > 1 and min(b, b2) - max(t, t2) > 3:
                out.append(f"overlap: {s!r} and {s2!r}")
    return out

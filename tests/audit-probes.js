/*
  Layout and contrast probes for the admin harness, shipped INSIDE each page.

  They used to be pasted into the console per page, which quietly stopped
  working the moment a navigation cleared the global — five panes reported
  `undefined` and that reads exactly like five passes. Living in the page means
  they cannot be absent without the page failing to load.

  Both probes are self-testing: call __selftest() to inject a deliberately
  broken element and confirm each one reports it.
*/

/*
  Is this element part of a loading skeleton rather than the page?

  ── WHY THIS EXISTS ──
  A streamed Next route keeps its loading.tsx skeleton in the DOM alongside the
  real content until React commits the swap, and React defers that work while
  the document is hidden — which a browser pane driven by a tool usually is. So
  "wait for the skeleton to go" can wait forever, on a page whose real content
  is already sitting right there.

  Measuring the skeleton is worse than waiting: it has real geometry and real
  colours, so it produces a confident, entirely fictional report. Excluding it
  is both correct and sufficient — the placeholder is decorative by
  construction, and its insides are aria-hidden.
*/
function inSkeleton(el) {
  return !!(el.closest && el.closest('[aria-busy="true"], .pbk'));
}

/**
 * Is this inside a CLOSED off-canvas panel?
 *
 * The mobile navigation drawer is `position: fixed` with
 * `transform: translateX(-300px)` and `data-open="false"` — parked entirely
 * off the left edge until somebody opens it. Every one of its fifty-odd
 * descendants therefore sits outside the viewport, and __overflow reported all
 * of them the first time MailNav was ever rendered (7 Sep 2026).
 *
 * None of it is a reflow failure. 1.4.10 is about content that REQUIRES
 * horizontal scrolling, and the document scrollWidth was exactly the viewport
 * width — a closed drawer causes no scrolling at all, which is the entire
 * point of parking it there.
 *
 * Deliberately narrow, because the easy version of this exclusion would hide
 * real findings. All three must hold: the ancestor is taken out of flow with
 * `position: fixed` or `absolute`, it is *entirely* outside the viewport
 * rather than merely poking over the edge, and it is MARKED closed. An element
 * half off the screen, or one with no closed marker, is still reported.
 *
 * The panel's contrast and target sizes are still measured — those matter for
 * when it opens, and it is `visibility: visible` throughout.
 */
function offCanvasClosed(el, vw) {
  for (let a = el; a && a !== document.body; a = a.parentElement) {
    const cs = getComputedStyle(a);
    if (cs.position !== "fixed" && cs.position !== "absolute") continue;
    const r = a.getBoundingClientRect();
    const fullyOut = r.right <= 0 || r.left >= vw;
    if (!fullyOut) continue;
    const closed =
      a.getAttribute("data-open") === "false" ||
      a.getAttribute("aria-hidden") === "true" ||
      a.hasAttribute("inert") ||
      a.getAttribute("aria-expanded") === "false";
    if (closed) return true;
  }
  return false;
}

/**
 * Is this a POSITIONED box inside a CLOSED <details>, laid out somewhere it
 * will never be drawn?
 *
 * The operator pill keeps its session detail in a <details>, in a panel that
 * is `position: absolute`. While the disclosure is closed the browser does
 * not draw that panel, but still hands back a layout box for it, laid out
 * against the closed content slot rather than the pill. At 375px the box
 * reached past the left edge of the screen, and __overflow reported
 * .pbi-panel, its lead and its meta as clipped (2 Dec 2026). That box exists
 * only while closed, so it says nothing about the panel anybody sees.
 *
 * Narrow on purpose, twice over. Only a box taken out of flow (absolute or
 * fixed), or something inside one, is skipped: those are the boxes whose
 * containing block changes when the disclosure shuts. Content in normal flow
 * lays out at the same width open or closed, so a closed FAQ answer too wide
 * for a phone is still reported, as it should be, since no harness writes
 * one open. And a details element's own <summary> is drawn while closed, so
 * nothing in it is skipped.
 */
function positionedInClosedDetails(el) {
  const summary = el.closest("summary");
  for (
    let d = el.parentElement && el.parentElement.closest("details:not([open])");
    d;
    d = d.parentElement && d.parentElement.closest("details:not([open])")
  ) {
    if (summary && summary.parentElement === d) continue;
    for (let a = el; a && a !== d; a = a.parentElement) {
      const p = getComputedStyle(a).position;
      if (p === "absolute" || p === "fixed") return true;
    }
  }
  return false;
}

window.__overflow = function () {
  const vw = document.documentElement.clientWidth;
  const clipped = [];
  const loose = [];
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0) return;
    if (r.right <= vw + 1 && r.left >= -1) return;
    if (offCanvasClosed(el, vw)) return;
    if (positionedInClosedDetails(el)) return;
    let a = el.parentElement;
    let verdict = "loose";
    while (a && a !== document.body) {
      const o = getComputedStyle(a).overflowX;
      // auto/scroll means the content is reachable. hidden means it is cut
      // off with no way to get to it, which is the worse outcome, not an
      // excuse — an earlier version of this treated them the same and could
      // therefore never report anything.
      if (o === "auto" || o === "scroll") { verdict = "ok"; break; }
      if (o === "hidden") { verdict = "clipped"; break; }
      a = a.parentElement;
    }
    const label = (el.className || el.tagName).toString().slice(0, 42) + " r=" + Math.round(r.right);
    if (verdict === "clipped") clipped.push(label);
    else if (verdict === "loose") loose.push(label);
  });
  return { doc: document.documentElement.scrollWidth, vw, clipped, loose };
};

/*
  Colour parsing, done by the browser rather than by hand.

  This used to be a regex over rgb()/rgba(), which is every colour a computed
  style reports — right up until it is not. The mail views paint label chips
  with oklch(), Chrome reports oklch() back verbatim, and the probe threw. It
  was right to throw (a colour that cannot be read is a broken check, not an
  absent problem), but the answer is not to bolt on an oklch parser and then a
  lab() one and then color-mix().

  A 1x1 canvas converts anything the browser can paint into sRGB bytes, which
  is the space WCAG contrast is defined in. getImageData returns
  non-premultiplied RGBA, so alpha survives for the compositing below.
*/
const probeCanvas = document.createElement("canvas");
probeCanvas.width = probeCanvas.height = 1;
const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });

const parse = (s) => {
  if (!s || s === "transparent" || s === "none") return { r: 0, g: 0, b: 0, a: 0 };
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillStyle = "#000";
  // An unparseable value leaves fillStyle at the previous one, so a colour the
  // browser rejects reads back as the sentinel black rather than silently
  // becoming whatever was measured last.
  probeCtx.fillStyle = s;
  if (probeCtx.fillStyle === "#000" && !/^(#000000|#000|black|rgba?\(0, ?0, ?0)/.test(s.trim())) {
    return null;
  }
  probeCtx.clearRect(0, 0, 1, 1);
  probeCtx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probeCtx.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: a / 255 };
};

const over = (fg, bg) => ({
  r: fg.r * fg.a + bg.r * (1 - fg.a),
  g: fg.g * fg.a + bg.g * (1 - fg.a),
  b: fg.b * fg.a + bg.b * (1 - fg.a),
  a: 1,
});

/**
 * A colour knocked back by an `opacity` PROPERTY.
 *
 * Folded into the colour's own alpha rather than applied afterwards, so a
 * half-transparent ink inside a faded element composites once, in the right
 * order. `fade(c, 1)` returns the colour unchanged, which is the common path.
 */
const fade = (c, alpha) => (alpha >= 1 ? c : { ...c, a: c.a * alpha });

const lum = (c) => {
  const f = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
};

const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

/*
  The composited ground behind an element.

  Alpha compositing is not optional here. A helper that reads only the nearest
  declared background reported a pill in this product at 1.61:1 when it was
  really 4.63:1, and "fixing" that would have broken working design.
*/
/*
  A gradient is a background too.

  ── THE MIRROR OF THE GRADIENT-TEXT BUG ──
  An element painted with `background: var(--accent-grad)` has a TRANSPARENT
  background-color; the colour lives in background-image. Walking past it lands
  on whatever is behind — which for .pbo-go on a white card meant measuring
  white text against white and reporting 1:1 on a button anybody can read.

  The worst stop is used, since the text crosses all of them, and it stops the
  walk the way an opaque colour would. Same treatment the --accent-grad guard
  in tests/contrast-tokens.test.ts gives it.
*/
const gradientStops = (cs) => {
  if (!/gradient/.test(cs.backgroundImage)) return null;
  const stops = (cs.backgroundImage.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/gi) || [])
    .map(parse)
    .filter((c) => c && c.a > 0);
  return stops.length ? stops : null;
};

const ground = (el, forFg) => {
  const stack = [];
  let n = el;
  while (n) {
    const cs = getComputedStyle(n);

    const stops = gradientStops(cs);
    if (stops) {
      // Pick the stop that is worst for this ink, or the darkest when the ink
      // is not known — either way the gradient is opaque and the walk ends.
      let worst = stops[0];
      if (forFg) {
        let low = Infinity;
        for (const s of stops) {
          const r = ratio(over(forFg, s), s);
          if (r < low) { low = r; worst = s; }
        }
      }
      stack.push(worst);
      break;
    }

    const c = parse(cs.backgroundColor);
    if (c && c.a > 0) {
      stack.push(c);
      if (c.a === 1) break;
    }
    n = n.parentElement;
  }
  if (!stack.length) return { r: 255, g: 255, b: 255, a: 1 };
  let base = stack[stack.length - 1];
  for (let i = stack.length - 2; i >= 0; i--) base = over(stack[i], base);
  return base;
};

/**
 * Is this text part of an INACTIVE user interface component?
 *
 * 1.4.3 exempts those outright, and the product leans on it: a Save button
 * stays disabled until a field changes, dimmed to 0.5 opacity, which measures
 * about 2.1:1 and is correct.
 *
 * Exempt findings are RETURNED rather than dropped, on the same principle that
 * keeps skeletons visible to __ready: an exemption applied silently is
 * indistinguishable from a probe that stopped looking. The caller filters;
 * the probe reports what it decided and why.
 *
 * Deliberately narrow. `disabled` is a real DOM property on real controls and
 * aria-disabled is its ARIA equivalent; a merely greyed-out div that is still
 * clickable is NOT inactive and stays a failure.
 */
function inactive(el) {
  const ctl = el.closest("button,input,select,textarea,fieldset,option,[aria-disabled='true']");
  if (!ctl) return false;
  return ctl.disabled === true || ctl.getAttribute("aria-disabled") === "true";
}

/**
 * 1.4.3 by default; pass "AAA" for 1.4.6, which asks 7:1 for normal text and
 * 4.5:1 for large. Same measurement, higher bar — so a AAA run reports the
 * AA failures too, and an element that fails only AAA is one that passes AA.
 */
window.__contrast = function (level) {
  const aaa = level === "AAA";
  const normalNeed = aaa ? 7 : 4.5;
  const largeNeed = aaa ? 4.5 : 3;
  const out = [];
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    const hasText = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 1,
    );
    if (!hasText) return;
    const r = el.getBoundingClientRect();
    /*
      1px is the visually-hidden idiom, not a real box.

      .pbm-sr carries text for screen readers only — "Unread", "Last reply
      sent" — clipped to a 1x1 rect. Measuring its contrast reports a failure
      on text no sighted user can see, and "fixing" it would change nothing
      except the numbers here. A zero check alone let all of those through.
    */
    if (r.width <= 1 || r.height <= 1) return;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.opacity === "0") return;
    if (cs.clipPath === "inset(50%)" || cs.clip === "rect(0px, 0px, 0px, 0px)") return;

    /*
      ── OPACITY IS PART OF THE INK ──

      This probe read `opacity` only as a yes/no — 0 meant hidden, anything
      else was ignored — so text faded by a PROPERTY measured as if it were
      at full strength. Two real cases in this product were invisible to it
      for exactly that reason, and both were found by hand on 11 Sep 2026:

        .pbm-nav-heading   --nav-muted at 0.75, reported ~8:1, actually 4.28
        .pbm-rail-row      --text at 0.45, reported ~14:1, actually 2.75

      The second is a disabled control and 1.4.3 exempts it, so it would have
      come back marked `exempt` — but the first is a plain section heading
      with no exemption at all, and the probe called it clean.

      It matters more in light than in dark: fading dark ink toward a pale
      ground loses far more contrast than fading light ink toward a dark one,
      so an opacity chosen while every surface was dark quietly stops working
      the moment one of them is pale.

      ── THE APPROXIMATION, STATED ──
      Ancestor opacity is multiplied in, because opacity composites down the
      tree. Where the fade is on an ANCESTOR its background fades too, and
      this measures the faded ink over the UNFADED ground — so such a reading
      is approximate. The element's own opacity, which is the common case and
      both of the ones above, is exact.
    */
    let alpha = 1;
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const o = parseFloat(getComputedStyle(node).opacity);
      if (!Number.isNaN(o)) alpha *= o;
    }
    // Below this the text is decoration or mid-transition, not something a
    // reader is expected to make out; reporting it would be noise.
    if (alpha < 0.05) return;

    /*
      ── GRADIENT TEXT IS NOT TRANSPARENT TEXT ──
      The homepage paints its hero emphasis with `background-clip: text` and a
      transparent fill, so `color` computes to rgba(0,0,0,0). Read naively that
      is text the same colour as its background, and this probe duly reported
      the h1 at 1:1 — a headline anyone can see perfectly well.

      What a reader actually sees is the gradient. Each stop is measured
      against the ground and the WORST one is used, since the text spans all of
      them. Same approach as the --accent-grad guard in the contrast test.
    */
    const clip = cs.webkitBackgroundClip || cs.backgroundClip;
    const fill = cs.webkitTextFillColor || cs.color;
    const isGradientText =
      clip === "text" && parse(fill) && parse(fill).a === 0 && /gradient/.test(cs.backgroundImage);
    if (isGradientText) {
      const bgForText = ground(el.parentElement || el);
      const stops = (cs.backgroundImage.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/gi) || [])
        .map(parse)
        .filter(Boolean);
      // A gradient whose stops cannot be read is a broken check, not a pass.
      if (stops.length === 0) throw new Error("gradient text with no readable stops: " + cs.backgroundImage);
      const px2 = parseFloat(cs.fontSize);
      const bold2 = parseInt(cs.fontWeight, 10) >= 700;
      const need2 = px2 >= 24 || (px2 >= 18.66 && bold2) ? largeNeed : normalNeed;
      let worst = Infinity;
      for (const stop of stops) {
        worst = Math.min(worst, ratio(over(fade(stop, alpha), bgForText), bgForText));
      }
      if (worst < need2) {
        out.push({
          cls: (el.className || el.tagName).toString().slice(0, 34),
          text: el.textContent.trim().slice(0, 40),
          px: Math.round(px2 * 10) / 10,
          got: Math.round(worst * 100) / 100,
          need: need2,
          note: "gradient text, worst stop",
          exempt: inactive(el) ? "inactive control (1.4.3)" : null,
        });
      }
      return;
    }

    const fgRaw = parse(cs.color);
    // Never `if (!x) return` in a check: a colour that cannot be read is a
    // broken probe, not an absent problem.
    if (!fgRaw) throw new Error("unparsed colour: " + cs.color);
    // The ink is passed in so a gradient ground can be judged at its worst
    // stop FOR THIS TEXT rather than at an arbitrary one.
    const bg = ground(el, fgRaw);
    const fg = over(fade(fgRaw, alpha), bg);
    const px = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = px >= 24 || (px >= 18.66 && bold);
    const need = large ? largeNeed : normalNeed;
    const got = ratio(fg, bg);
    if (got < need) {
      out.push({
        cls: (el.className || el.tagName).toString().slice(0, 34),
        text: el.textContent.trim().slice(0, 40),
        px: Math.round(px * 10) / 10,
        got: Math.round(got * 100) / 100,
        need,
        exempt: inactive(el) ? "inactive control (1.4.3)" : null,
      });
    }
  });
  return out;
};

/** WCAG 2.2 2.5.8, including the 24px spacing exception. */
/**
 * 2.5.8 at 24px by default. Pass 44 for 2.5.5 (AAA), which has NO spacing
 * exception — so at that level read `failing` and `exemptButSmall` together;
 * the second is what the AA exception would have let through.
 */
window.__targets = function (min) {
  const MIN = min || 24;
  const sel =
    'a,button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[tabindex]:not([tabindex="-1"])';
  const els = [...document.querySelectorAll(sel)].filter((e) => {
    if (inSkeleton(e)) return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  /*
    A hidden control's target is its label.

    The theme picker is the case: a 1x1 opacity-0 radio inside a 161x168
    <label> card. That is the correct, accessible way to build it — the card is
    what anyone taps — but measuring the input's own box reports six failures
    and invites somebody to "fix" markup that was already right.

    So a control wrapped in (or pointed at by) a label is measured by the union
    of the two. Same principle as the pseudo-element hit test below: measure
    what the pointer actually lands on.
  */
  const labelFor = (e) => {
    const wrapping = e.closest && e.closest("label");
    if (wrapping) return wrapping;
    if (!e.id) return null;
    try {
      return document.querySelector(`label[for="${CSS.escape(e.id)}"]`);
    } catch {
      return null;
    }
  };
  const union = (a, b) => {
    const left = Math.min(a.left, b.left);
    const top = Math.min(a.top, b.top);
    const right = Math.max(a.right, b.right);
    const bottom = Math.max(a.bottom, b.bottom);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };

  const c = els.map((e) => {
    let r = e.getBoundingClientRect();
    const lab = labelFor(e);
    if (lab) {
      const lr = lab.getBoundingClientRect();
      if (lr.width > 0 && lr.height > 0) r = union(r, lr);
    }
    /*
      Two centres. `cx, cy` is the centre of the box INCLUDING the label,
      which is what the crowding test measures distance between. `ocx, ocy`
      is the control's own centre, which is where the hit-testing square is
      placed: a 48x28 switch with a wide label beside it had its square placed
      at the centre of the pair, off the switch entirely, and was reported
      small forever while every corner of a square on the switch itself hit.
    */
    const own = e.getBoundingClientRect();
    return {
      e,
      lab,
      r,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
      ocx: own.left + own.width / 2,
      ocy: own.top + own.height / 2,
    };
  });
  /*
    Does a 24px box centred on this control actually hit it?

    getBoundingClientRect measures the element's own box and nothing else, so
    a control whose hit area is grown with a pseudo-element — which is how you
    give a 14px icon a 24px target without inflating the layout around it —
    reads as 14px and gets reported forever. .pbm-label-x is exactly that.

    elementFromPoint answers the question the success criterion is really
    asking: if a finger lands here, does this control receive it. Pseudo
    elements are hit-testable and report their originating element, so the
    grown area is measured rather than guessed at.

    ── A POINT ON THE PAGE AROUND IT IS NOT A HIT (5 Dec 2026) ──
    This also counted any element that CONTAINS the control, so a point in
    the margin round a button landed on the column holding it and "hit".
    A 36x36 button with 8px clear round it on the welcome screen passed
    __targets(44); every small control in open space did. What a pointer
    landing on an ancestor activates is the control only when that
    ancestor is the control's own <label>, which is the case the clause was
    there for: a radio drawn as a card or a segment is an invisible input
    inside one. __selftest's "spaced" case places a small button in clear
    space with only its own container round it.
  */
  const hitsAt = (t, dx, dy) => {
    const el = document.elementFromPoint(t.ocx + dx, t.ocy + dy);
    if (!el) return false;
    return el === t.e || t.e.contains(el) || (t.lab !== null && t.lab.contains(el));
  };
  /*
    Only controls a pointer can REACH count as targets.

    The nav drawer's "More" section collapses to zero width, and the eight
    folder rows inside it keep a 28px box that no pointer can land on — the
    sweep reported all eight as under-sized on 8 Sep 2026. A control that
    elementFromPoint cannot find at its own centre is not a target anybody is
    being asked to hit; it is hidden, and belongs to the disclosure that
    hides it. Reported separately, so "unreachable" is visible rather than
    silently dropped.
  */
  /*
    Two signals, and the difference between them mattered within the hour.

    A control inside a box with no width or height is COLLAPSED: a closed
    disclosure holds it, and nothing presents it. That is the eight "More"
    rows, and it is decided from geometry, so it works anywhere on the page.

    A control whose centre is inside the viewport and yet elementFromPoint
    returns something else is COVERED. That is also unreachable — but the
    test is only meaningful inside the viewport, where elementFromPoint can
    answer. Outside it the call returns null for everything, and the first
    version of this filter read that null as "unreachable" and threw away the
    self-test's own probe buttons, which are appended at the bottom of the
    page. The self-test went red, which is what it is for.
  */
  const inView = (t) =>
    t.cx >= 0 && t.cy >= 0 && t.cx <= window.innerWidth && t.cy <= window.innerHeight;
  /*
    display: contents is not collapsed. Such a box has no rect of its own
    (zero by zero, always) while its children lay out in its parent as
    normal. The thread's label picker is one, by design, so its chips sit in
    the chip row, and this check read it as a closed disclosure: every
    control in the label row and the "+ Label" menu came back "unreachable"
    and was never measured. Found 17 Nov 2026 with the menu's rows at 38px.
  */
  /*
    A box that CLIPS to a pixel is collapsed too. The hosted signup form's
    honeypot sits in .s-trap, 1x1 with overflow hidden and parked at
    left -9999px, and its two 181x24 inputs were reported as failing targets
    on /s/[key] (2 Dec 2026). No pointer can land on a control drawn through
    a one-pixel hole, wherever the hole is.

    Decided from geometry rather than from the trap's aria-hidden and
    tabindex="-1". Those take a control out of the accessibility tree and the
    tab order, not out of reach of a mouse: a visible control marked that way
    is still a target, and an exemption keyed on them would hide it.

    One case it gets wrong, with no instance in the product today: a native
    input hidden this way with a <label for> drawn somewhere else is counted
    unreachable here rather than measured by its label. The hit test below
    already does the same to such an input inside the viewport.
  */
  const collapsed = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === "contents") continue;
      const r = a.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return true;
      const clips = cs.overflowX !== "visible" || cs.overflowY !== "visible";
      if (clips && (r.width <= 1 || r.height <= 1)) return true;
    }
    return false;
  };
  /*
    Runs `test` on a control scrolled to the middle of its scroller, then
    puts every scroller back.

    ── EVERY BOX THE JUMP MOVED GOES BACK, NOT ONLY THE WINDOW (5 Dec 2026) ──
    This used to save and restore window.scrollX/Y and nothing else. A
    signed-in screen does not scroll the window: its page column
    (.pbm-page.pb-scroll) does, so scrollIntoView moved the column and
    window.scrollTo put back a window that had never moved. The probe left
    the welcome screen's column at 281px instead of 1426, under every probe
    run after it, and every control measured after the jump was hit-tested
    where it had been BEFORE the column moved. Now each ancestor's offsets
    are saved and any that changed is put back. `behavior: "instant"`
    because a scroller with CSS scroll-behavior: smooth (.pbo-slides) would
    otherwise still be moving when the points are tested.
  */
  const centred = (t, test) => {
    const restore = [];
    for (let a = t.e.parentElement; a; a = a.parentElement) restore.push([a, a.scrollLeft, a.scrollTop]);
    t.e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const own = t.e.getBoundingClientRect();
    const result = test({ ...t, ocx: own.left + own.width / 2, ocy: own.top + own.height / 2 });
    for (const [a, left, top] of restore) {
      if (a.scrollLeft !== left || a.scrollTop !== top) a.scrollTo({ left, top, behavior: "instant" });
    }
    return result;
  };
  /*
    ── COVERED WHERE IT STANDS IS NOT COVERED (5 Dec 2026) ──
    A sticky bar over a control's centre made it "unreachable", and it was
    never measured. On the welcome screen at 375px, adding a product by
    keyboard leaves the column where the preview's two segments sit wholly
    under the sticky save bar, and the 44px check had been passing without
    looking at them. Anybody can scroll them out from under it. So a covered
    control is looked at once more, scrolled to the middle of its scroller,
    before it is called unreachable. One covered wherever it can be
    scrolled to, as a control under a fixed overlay is, is still
    unreachable; __selftest has both.
  */
  /*
    Reached, unlike hit, includes landing on something AROUND the control.
    A link broken over two lines has a box whose centre falls between its
    two fragments, on the sentence holding it ("Download your data" on
    /settings/billing at 375px). That is a hole in the box, not a cover
    over it, and the link goes on to be measured as the inline target it
    is. Covered means something not around it is on top.
  */
  const reachedAt = (t) => {
    const el = document.elementFromPoint(t.ocx, t.ocy);
    return el !== null && (hitsAt(t, 0, 0) || el.contains(t.e));
  };
  const reachable = c.filter((t) => !collapsed(t.e) && (!inView(t) || reachedAt(t) || centred(t, reachedAt)));
  const unreachable = c.length - reachable.length;

  /*
    The INLINE exception, which both 2.5.8 and 2.5.5 carry: a target "in a
    sentence or block of text", whose size is set by the line it sits in. A
    link in a paragraph is the case, and it is the one exception 2.5.5 keeps
    when it drops the spacing one. Decided from the DOM: an inline-level
    element with text-node siblings that say something is in a sentence.
    Reported as `inline`, not dropped — same rule as `exempt` in __contrast.

    The sentence can be further up than the parent. The pricing page lists
    its sources as "checked in November 2026: Front, Help Scout, Missive",
    each link inside a <span> of its own (React needs one per mapped item),
    so the link's only siblings were nothing or a lone comma. Front and
    Missive were reported as small targets while sitting in a sentence. So
    the walk goes up through inline ancestors, and stops at the first box
    that is not inline: that box holds the line, and if none of it on the way
    up says anything, the link is standing on its own.
  */
  const inSentence = (el) => {
    if (getComputedStyle(el).display !== "inline") return false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if ([...p.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1)) return true;
      if (getComputedStyle(p).display !== "inline") return false;
    }
    return false;
  };

  const effectively24 = (t) => {
    const r = MIN / 2 - 0.5; // just inside the box, to stay off the boundary
    const square = (at) =>
      [[0, 0], [-r, -r], [r, -r], [-r, r], [r, r], [-r, 0], [r, 0], [0, -r], [0, r]].every(([dx, dy]) =>
        hitsAt(at, dx, dy),
      );
    /*
      elementFromPoint answers only inside the viewport. A control below the
      fold — the second toggle on the auto-reply page sits at y=2675 in an
      812px frame — got null for every point and was reported small for the
      whole afternoon while every point on it hit once scrolled to. So it is
      scrolled into view for the test and put back afterwards (`centred`);
      the positions every other control was measured at, and the distances
      the crowding check uses, were taken before and depend on it going back
      exactly.
    */
    const outside =
      t.ocy < 0 || t.ocy > window.innerHeight || t.ocx < 0 || t.ocx > window.innerWidth;
    /*
      ── A STICKY BAR OVER THE EDGE IS WHERE IT IS, NOT HOW BIG IT IS (5 Dec 2026) ──
      A control in view was tested only where it stood. On the welcome screen
      at 375px, adding a product leaves the column scrolled so the preview's
      two segments (38px drawn, 44px with their ::after) end at y=805 and
      the sticky save bar starts at 805.5. The 3px of hit area below each was
      under the bar, the lower points landed on .nw-bar, and both came back
      in `exemptButSmall`. Scrolled anywhere else they hit on all nine. Any
      control beside a sticky header or footer does that at SOME scroll
      position, which says nothing about its size.
      So a control that misses where it stands is tested once more, scrolled
      to the middle of its scroller. One covered wherever it can be scrolled
      to (a fixed overlay over a fixed bar, as the operator pill was over
      Save draft) misses both times and is still reported; __selftest has
      that case beside this one.
    */
    if (!outside && square(t)) return true;
    return centred(t, square);
  };

  const small = [];
  const inline = [];
  for (const t of reachable) {
    if (t.r.width >= MIN && t.r.height >= MIN) continue;
    if (inSentence(t.e)) {
      inline.push({ cls: (t.e.className || t.e.tagName).toString().slice(0, 34), text: (t.e.textContent || "").trim().slice(0, 26) });
      continue;
    }
    // Small box, but the pointer still lands on it across the whole square.
    if (effectively24(t)) continue;
    // The exception is measured as a 24px circle on each centre: if no other
    // target's centre falls inside it, the small target still passes.
    let near = null;
    for (const o of reachable) {
      if (o === t) continue;
      const d = Math.hypot(o.cx - t.cx, o.cy - t.cy);
      if (d < MIN) { near = Math.round(d); break; }
    }
    small.push({
      cls: (t.e.className || t.e.tagName).toString().slice(0, 34),
      text: (t.e.textContent || "").trim().slice(0, 26),
      w: Math.round(t.r.width),
      h: Math.round(t.r.height),
      crowdedBy: near,
      fails: near !== null,
    });
  }
  return { total: els.length, unreachable, inline, failing: small.filter((s) => s.fails), exemptButSmall: small.filter((s) => !s.fails) };
};

/**
 * Sentences that were made into flex rows.
 *
 * ── THE SIGNATURE IS AN ANONYMOUS FLEX ITEM ──
 * A flex container blockifies every child, and each run of raw text between
 * its elements becomes an ANONYMOUS flex item. So `<p class="flex">Right now
 * it is <b>09:00</b> in Europe/London</p>` is not one wrapping paragraph, it
 * is five items in a row that cannot wrap across each other.
 *
 * That is what .st-status was: eight items running to 404px inside a 375px
 * phone, with the clock clipped off the end. It is invisible until the
 * sentence is long enough, which is why it survived — the text only overflows
 * in the configuration that produces the longest string.
 *
 * A key/value row of <span>s in a flex container is fine and common, so a bare
 * "text inside flex" would cry wolf constantly. The report is narrowed to
 * containers that do NOT wrap and whose items already exceed their own width —
 * the state that actually clips.
 */
window.__flexSentences = function () {
  const out = [];
  const vw = document.documentElement.clientWidth;
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    /*
      Same closed-drawer exclusion as __overflow, and for a sharper reason:
      inside a translated subtree a Range's rect does not always carry the
      transform, so the nav avatar measured boxRight -242 against contentRight
      0 and was reported as a sentence overflowing by 242px. It is one letter
      in a circle. The reading was of the transform, not of the layout.
    */
    if (offCanvasClosed(el, vw)) return;
    const cs = getComputedStyle(el);
    if (cs.display !== "flex" && cs.display !== "inline-flex") return;
    if (cs.flexWrap !== "nowrap") return;
    if (cs.flexDirection.startsWith("column")) return;

    const textKids = [...el.childNodes].filter(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 0,
    );
    if (textKids.length === 0) return;

    // Does it actually overflow its own box? A short sentence in a flex row is
    // wrong in principle but harms nobody, and reporting it buries the ones
    // that clip.
    /*
      Measure the ANONYMOUS items too, not just the element children.

      The first version of this looped over el.children and reported nothing
      anywhere — including on its own self-test injection, which is the only
      reason it was caught. The text runs are the items that overflow, and they
      are not elements, so `children` cannot see them. A Range around each text
      node can.
    */
    const box = el.getBoundingClientRect();
    let widest = 0;
    for (const kid of el.children) {
      const r = kid.getBoundingClientRect();
      if (r.right > widest) widest = r.right;
    }
    for (const node of textKids) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.right > widest) widest = r.right;
    }
    if (widest <= box.right + 1) return;

    out.push({
      cls: (el.className || el.tagName).toString().slice(0, 40),
      text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 60),
      boxRight: Math.round(box.right),
      contentRight: Math.round(widest),
      items: el.childNodes.length,
    });
  });
  return out;
};

/**
 * No text under 12px (Jordan, 10 Dec 2026: "ensure no text below 12px on both
 * desktop and mobile").
 *
 * Reports every element holding its own words, a field's value or
 * placeholder, and ::before/::after words, drawn under `min` px. An ancestor's
 * transform is multiplied in, since a 14px line scaled to 0.5 is read at 7.
 * Text nobody can see (zero box, visibility hidden, the 1px hidden idiom) is
 * left out.
 */
window.__minText = function (min) {
  const floor = min || 12;
  const out = [];
  document.querySelectorAll("body, body *").forEach((el) => {
    if (inSkeleton(el) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) return;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return;
    if (getComputedStyle(el).visibility === "hidden") return;
    // offsetHeight is rounded, so a difference under a pixel is not a transform.
    const scale = el.offsetHeight && Math.abs(box.height - el.offsetHeight) >= 1 ? box.height / el.offsetHeight : 1;
    const report = (pseudo, text) => {
      const px = parseFloat(getComputedStyle(el, pseudo || null).fontSize) * Math.min(1, scale);
      // A hair under, for a transform's rounding.
      if (px < floor - 0.01) {
        out.push({
          cls: (el.getAttribute("class") || el.tagName).slice(0, 38) + (pseudo || ""),
          text: text.replace(/\s+/g, " ").trim().slice(0, 40),
          px: Math.round(px * 100) / 100,
        });
      }
    };
    const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (own.length) report("", own.map((n) => n.textContent).join(" "));
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el.value || el.placeholder)) {
      report("", el.value || el.placeholder);
      if (el.placeholder) report("::placeholder", el.placeholder);
    }
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(el, pseudo).content;
      const words = /^"(.*[^\s].*)"$/.exec(content);
      if (words) report(pseudo, words[1]);
    }
  });
  return out;
};

/** Injects a broken element and confirms each probe reports it. */
window.__selftest = function () {
  const host = document.querySelector(".pba-content") || document.body;

  const wide = document.createElement("div");
  // Relative to the viewport, not a fixed 900px. A fixed width fits inside a
  // desktop window, so the self-test quietly reported "cannot see overflow"
  // at 1280 — which is indistinguishable from the probe being broken.
  wide.style.cssText = `width:${document.documentElement.clientWidth * 2}px;height:8px`;
  host.appendChild(wide);
  const seen = window.__overflow();
  /*
    A verdict, not a boolean.

    Above 980px .pba-content carries `overflow-y: auto`, and CSS computes
    overflow-x to `auto` whenever the other axis is not visible — so the probe
    lands in a genuine scroller there and is correctly NOT reported. A bare
    false could not be told apart from a probe that had stopped working, which
    is the whole thing this function exists to rule out.
  */
  const sawOverflow =
    seen.clipped.length + seen.loose.length > 0
      ? "reported"
      : "absorbed by a scrolling ancestor (expected above 980px)";
  wide.remove();

  /*
    `width:240px;display:block` is load-bearing, not styling.

    __contrast skips anything 1px or smaller — the visually-hidden idiom — and
    on a harness page the host is `document.body`, which lays its children out
    with no width at all. The canary came back 0x48 and was skipped, so BOTH
    contrast self-tests reported false on every harness page: the probe looked
    broken when it was working, which is the same failure as a probe that
    looks fine when it is broken. Found on 11 Sep 2026 running this against
    the rail.
  */
  const faint = document.createElement("p");
  faint.style.cssText =
    "color:rgba(120,120,140,0.55);font-size:13px;background:rgba(255,255,255,0.04);width:240px;display:block";
  faint.textContent = "deliberately illegible probe";
  host.appendChild(faint);
  const sawContrast = window.__contrast().length > 0;
  faint.remove();

  /*
    The same check for text faded by an OPACITY PROPERTY rather than by its
    colour's own alpha. Separate from the one above on purpose: until
    11 Sep 2026 __contrast read opacity as a yes/no and measured faded ink at
    full strength, so a probe that passed the `faint` case above was still
    blind to a whole class of real defect — two of which were in this product
    and were found by hand instead.

    The ink here is near-black on white, which is 19:1 unfaded and about 1.6:1
    at 0.12. If this comes back false, the opacity path has stopped working
    and every faded element on the page is being reported as if it were solid.
  */
  const faded = document.createElement("p");
  faded.style.cssText =
    "color:#111;background:#fff;font-size:13px;opacity:0.12;width:240px;display:block";
  faded.textContent = "deliberately faded probe";
  host.appendChild(faded);
  const sawFadedContrast = window
    .__contrast()
    .some((x) => (x.text || "").indexOf("deliberately faded") !== -1);
  faded.remove();

  const a = document.createElement("button");
  const b = document.createElement("button");
  for (const el of [a, b]) {
    el.style.cssText = "width:14px;height:14px;padding:0;position:relative";
    host.appendChild(el);
  }
  b.style.left = "-6px";
  const sawTarget = window.__targets().failing.length > 0;
  a.remove();
  b.remove();

  // A sentence in a nowrap flex row, long enough to overflow its own box —
  // exactly the .st-status shape.
  const row = document.createElement("p");
  row.style.cssText = "display:flex;flex-wrap:nowrap;width:120px";
  row.append(
    "Right now it is ",
    Object.assign(document.createElement("b"), { textContent: "09:00" }),
    " in Europe/London and this keeps going well past the box",
  );
  host.appendChild(row);
  const sawFlexSentence = window.__flexSentences().length > 0;
  row.remove();

  /*
    A paragraph sized in px — the regression __textZoom exists to catch now
    that the product is entirely in rem.

    Worth its own case because this probe spent its whole life unable to
    report the very thing it was named for: it doubled every element inline,
    so a stylesheet full of px produced a clean 200% reading. A guard that
    could not fail is worse than no guard, so this one is made to fail here
    before any page is called clean by it.
  */
  const stuck = document.createElement("p");
  stuck.style.cssText = "font-size:13px";
  stuck.textContent = "sized in px and cannot be enlarged";
  host.appendChild(stuck);
  const sawUnscaled = window.__textZoom().unscaled.length > 0;
  stuck.remove();

  /*
    The 12px floor, four ways: plain small text, a big font scaled down, words
    in a ::before, and a small placeholder. The fifth is 12px exactly, which
    must not be reported.
  */
  const tiny = document.createElement("div");
  tiny.innerHTML =
    '<style>.selftest-tiny-pseudo::before{content:"small words";font-size:10px;display:block}</style>' +
    '<p class="selftest-tiny" style="font-size:11.5px;width:200px">eleven and a half</p>' +
    '<p class="selftest-tiny-scaled" style="font-size:16px;transform:scale(0.5);width:200px">shrunk to eight</p>' +
    '<p class="selftest-tiny-pseudo" style="font-size:16px;width:200px"></p>' +
    '<input class="selftest-tiny-field" placeholder="ten" style="font-size:10px !important">' +
    '<p class="selftest-tiny-ok" style="font-size:12px;width:200px">twelve is allowed</p>';
  host.appendChild(tiny);
  const small = window.__minText().map((x) => x.cls);
  tiny.remove();
  const sawTinyText =
    ["selftest-tiny", "selftest-tiny-scaled", "selftest-tiny-pseudo::before", "selftest-tiny-field"].every((c) => small.includes(c));
  const ignoredTwelve = !small.includes("selftest-tiny-ok");

  /*
    A link round a picture, three ways: the picture's alt is its name, so the
    first must not be reported; an empty alt, and a picture hidden from screen
    readers, name nothing, so the other two must be.
  */
  const pictures = document.createElement("div");
  pictures.innerHTML =
    '<a href="#x" class="selftest-pic-named"><img alt="A red kettle" width="20" height="20"></a>' +
    '<a href="#x" class="selftest-pic-empty"><img alt="" width="20" height="20"></a>' +
    '<a href="#x" class="selftest-pic-hidden"><span aria-hidden="true"><img alt="A red kettle" width="20" height="20"></span></a>';
  host.appendChild(pictures);
  const nameless = window.__names().map((x) => x.cls);
  pictures.remove();
  const ignoredNamedPicture = !nameless.includes("selftest-pic-named");
  const sawNamelessPicture = ["selftest-pic-empty", "selftest-pic-hidden"].every((c) => nameless.includes(c));

  /*
    Focusable inside aria-hidden, both ways. A plain button in an aria-hidden
    box must be reported; the same button with tabindex="-1" (parked, like
    the inbox swipe actions) must not. The second half went in with the fix
    on 21 Nov 2026, so the exemption cannot quietly swallow the real case.
  */
  const hidden = document.createElement("div");
  hidden.setAttribute("aria-hidden", "true");
  hidden.className = "selftest-hidden-focus";
  const live = document.createElement("button");
  live.textContent = "reachable";
  hidden.appendChild(live);
  host.appendChild(hidden);
  const mine = () =>
    window.__structure().problems.filter((p) => p.indexOf("selftest-hidden-focus") !== -1);
  const sawHiddenFocusable = mine().length > 0;
  live.setAttribute("tabindex", "-1");
  const ignoredParkedFocusable = mine().length === 0;
  hidden.remove();

  /*
    ── FOUR CASES ADDED 2 DEC 2026, EACH WITH ITS MIRROR ──
    Each fix below removed a false report, and an exclusion is exactly the
    kind of change that can swallow the real defect beside it. So every case
    checks both halves: the shape that was wrongly reported stays quiet, and
    the nearest real defect is still reported.
  */
  const smallOnes = (t) => t.failing.concat(t.exemptButSmall);
  const has = (list, cls) => list.some((x) => (x.cls || "").indexOf(cls) !== -1);

  // 1. A focusable control that is ITSELF aria-hidden, and the same control
  //    parked with tabindex="-1", which is allowed.
  const selfHidden = document.createElement("button");
  selfHidden.textContent = "announced as nothing";
  selfHidden.className = "selftest-hidden-self";
  selfHidden.setAttribute("aria-hidden", "true");
  host.appendChild(selfHidden);
  const mineSelf = () =>
    window.__structure().problems.filter((p) => p.indexOf("selftest-hidden-self") !== -1);
  const sawHiddenFocusableItself = mineSelf().length > 0;
  selfHidden.setAttribute("tabindex", "-1");
  const ignoredParkedHiddenItself = mineSelf().length === 0;
  selfHidden.remove();

  // 2. The honeypot shape: an input drawn through a 1x1 box that clips. And
  //    the same box NOT clipping, where the input is drawn in full and is a
  //    20px target anybody can hit. Both OUTSIDE the viewport, as the real
  //    trap is: inside it, the existing hit test already finds a clipped
  //    input covered, and this case would pass with the fix taken out (it
  //    did, the first time it was written).
  const trap = (overflow, cls) => {
    const box = document.createElement("div");
    box.style.cssText =
      "position:absolute;left:12px;width:1px;height:1px;z-index:2147483647;overflow:" + overflow +
      ";top:" + (document.documentElement.scrollHeight + 1000) + "px";
    const input = document.createElement("input");
    input.type = "text";
    input.className = cls;
    input.style.cssText =
      "display:block;width:120px;height:20px;min-height:0;margin:0;padding:0;border:1px solid;box-sizing:border-box";
    box.appendChild(input);
    document.body.appendChild(box);
    return box;
  };
  const shut = trap("hidden", "selftest-trap-clipped");
  const ignoredClippedTrap = !has(smallOnes(window.__targets(44)), "selftest-trap-clipped");
  shut.remove();
  const drawn = trap("visible", "selftest-trap-drawn");
  const sawUnclippedTrap = has(smallOnes(window.__targets(44)), "selftest-trap-drawn");
  drawn.remove();

  // 3. Links in a sentence, each in a wrapper <span> as React maps them on the
  //    pricing page; and a link in a wrapper with no sentence anywhere, which
  //    is a small target standing on its own. In a box fixed on top of
  //    everything, because a covered link is unreachable and is neither
  //    reported nor exempted: on the admin details page at 1280 the open
  //    dialog sat over the second link and this case could not see it.
  const onTop = document.createElement("div");
  onTop.style.cssText =
    "position:fixed;left:0;top:0;z-index:2147483647;width:260px;background:#fff;color:#111";
  document.body.appendChild(onTop);
  const link = (text, cls) => {
    const el = document.createElement("a");
    el.href = "#selftest";
    el.textContent = text;
    el.className = cls;
    el.style.display = "inline";
    return el;
  };
  const sentence = document.createElement("p");
  sentence.style.cssText = "display:block;width:240px";
  const firstWrap = document.createElement("span");
  firstWrap.append(link("Front", "selftest-inline-first"));
  const secondWrap = document.createElement("span");
  secondWrap.append(", ", link("Missive", "selftest-inline-second"));
  sentence.append("Their prices, checked in November: ", firstWrap, secondWrap, ". Pounds at a fixed rate.");
  onTop.appendChild(sentence);
  // A link broken over two lines, whose box's centre lands on the sentence
  // between its fragments: still a link in a sentence, not unreachable
  // (5 Dec 2026). Monospace and ch, so the break falls inside the link on
  // any machine; the case checks it did.
  const brokenLine = document.createElement("p");
  brokenLine.style.cssText = "display:block;width:20ch;margin:0;font-family:monospace;font-size:1rem;line-height:1.5";
  const broken = link("yy yy", "selftest-inline-broken");
  brokenLine.append("xxxxxxxxxxxxxxx ", broken, " zzzzzzzzzzzzzzzzzz");
  onTop.appendChild(brokenLine);
  const alone = document.createElement("div");
  alone.style.cssText = "display:block;width:240px";
  const aloneWrap = document.createElement("span");
  aloneWrap.append(link("Go", "selftest-inline-alone"));
  alone.append(aloneWrap);
  onTop.appendChild(alone);
  const t44 = window.__targets(44);
  const sawWrappedInline =
    has(t44.inline, "selftest-inline-first") &&
    has(t44.inline, "selftest-inline-second") &&
    !has(smallOnes(t44), "selftest-inline-first") &&
    !has(smallOnes(t44), "selftest-inline-second");
  const sawLoneWrappedLink =
    has(smallOnes(t44), "selftest-inline-alone") && !has(t44.inline, "selftest-inline-alone");
  const sawBrokenLinkInline = broken.getClientRects().length > 1 && has(t44.inline, "selftest-inline-broken");
  onTop.remove();

  // 4. A positioned panel too wide for the screen inside a CLOSED <details>,
  //    the pill's shape, which is not drawn; the same disclosure opened, where
  //    it is, and must be reported; and an IN-FLOW block too wide for the
  //    screen in a closed one, which lays out the same open or shut and must
  //    be reported too. On <body> so no scrolling ancestor can absorb them.
  const wideIn = (open, position, cls) => {
    const details = document.createElement("details");
    details.open = open;
    const summary = document.createElement("summary");
    summary.textContent = "disclosure probe";
    const disclosed = document.createElement("div");
    disclosed.className = cls;
    disclosed.style.cssText =
      "position:" + position + ";right:0;height:8px;width:" + document.documentElement.clientWidth * 2 + "px";
    details.append(summary, disclosed);
    document.body.appendChild(details);
    const o = window.__overflow();
    details.remove();
    return o.clipped.concat(o.loose).filter((l) => l.indexOf(cls) !== -1).length;
  };
  const ignoredClosedDetails = wideIn(false, "absolute", "selftest-details-panel") === 0;
  const sawOpenDetails = wideIn(true, "absolute", "selftest-details-panel") > 0;
  const sawClosedInFlowDetails = wideIn(false, "static", "selftest-details-flow") > 0;

  /*
    5. A page column that scrolls, not the window, with a sticky bar along
       its foot: the signed-in screen's shape (5 Dec 2026). Every button is
       38px; the "grown" ones reach 44px with a 3px ::after above and below,
       as the welcome screen's preview segments do. The floor under them is a
       sibling, not an ancestor, so a point that misses lands on something
       that cannot count as a hit.
       - A small control far below the fold, FIRST in the document, so
         __targets scrolls the column to test it. The column must be back at
         0 afterwards (it was left moved), and a grown button near the top,
         tested after the jump, must not be reported; a bare one beside it
         must be.
       - A grown button whose foot touches the sticky bar, so its lower 3px
         of hit area is under the bar where it stands. Scrolled clear it is
         a whole target and must not be reported.
       - The mirror: the same button held in place with position: fixed and
         the bar over its foot, which no scrolling clears. Reported.
       - A bare button wholly under the bar where it stands, which scrolls
         clear, so it must be measured and reported, not dropped as
         unreachable. And its mirror, held under the bar with position:
         fixed, which nobody can reach and which must not be measured.
       - A 36px button with 8px of its own container clear all round, so
         every point outside it lands on that container. Reported: a point
         on the page around a control is not a hit on it.
  */
  const BAR = 100;
  const sheet = document.createElement("style");
  // An attribute, not a second class: __targets cuts a class list to 34
  // characters, and a shared class in front pushed the one being looked for
  // off the end, so the first draft of this case could not fail.
  sheet.textContent = "[data-selftest-grown]::after{content:'';position:absolute;inset:-3px 0}";
  document.head.appendChild(sheet);
  const column = document.createElement("div");
  column.style.cssText =
    "position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;z-index:2147483647;background:#fff";
  const tall = document.createElement("div");
  tall.style.cssText = "position:relative;height:" + window.innerHeight * 3 + "px";
  const floor = document.createElement("div");
  floor.style.cssText = "position:absolute;inset:0";
  const placed = (cls, position, top, left, w, h, grown) => {
    const el = document.createElement("button");
    el.className = cls;
    if (grown) el.setAttribute("data-selftest-grown", "");
    el.style.cssText =
      "padding:0;margin:0;border:0;min-height:0;min-width:0;position:" + position + ";top:" + top +
      "px;left:" + left + "px;width:" + w + "px;height:" + h + "px";
    return el;
  };
  const atTheBar = window.innerHeight - BAR - 38;
  const underTheBar = window.innerHeight - BAR + 31;
  tall.append(
    floor,
    placed("selftest-scroll-below", "absolute", window.innerHeight * 2, 12, 14, 14, false),
    placed("selftest-scroll-grown", "absolute", 20, 12, 90, 38, true),
    placed("selftest-scroll-bare", "absolute", 20, 160, 90, 38, false),
    placed("selftest-sticky-edge", "absolute", atTheBar, 12, 90, 38, true),
    placed("selftest-sticky-pinned", "fixed", atTheBar, 160, 90, 38, true),
    placed("selftest-sticky-under", "absolute", underTheBar, 12, 90, 38, false),
    placed("selftest-sticky-covered", "fixed", underTheBar, 160, 90, 38, false),
  );
  const room = document.createElement("div");
  room.style.cssText = "position:absolute;top:80px;left:12px;padding:8px;background:#fff";
  room.appendChild(placed("selftest-spaced", "static", 0, 0, 36, 36, false));
  tall.appendChild(room);
  const bar = document.createElement("div");
  bar.style.cssText = "position:sticky;bottom:0;z-index:1;height:" + BAR + "px;background:#eee";
  column.append(tall, bar);
  document.body.appendChild(column);
  const scrolled = smallOnes(window.__targets(44));
  const keptColumnScroll = column.scrollTop === 0;
  column.remove();
  sheet.remove();
  const ignoredGrownAfterScroll =
    has(scrolled, "selftest-scroll-below") && !has(scrolled, "selftest-scroll-grown");
  const sawBareAfterScroll = has(scrolled, "selftest-scroll-bare");
  const ignoredStickyEdge = !has(scrolled, "selftest-sticky-edge");
  const sawPinnedUnderBar = has(scrolled, "selftest-sticky-pinned");
  const sawBareUnderBar = has(scrolled, "selftest-sticky-under");
  const ignoredCoveredUnderBar = !has(scrolled, "selftest-sticky-covered");
  const sawSpacedSmall = has(scrolled, "selftest-spaced");

  return {
    sawHiddenFocusable,
    ignoredParkedFocusable,
    sawHiddenFocusableItself,
    ignoredParkedHiddenItself,
    ignoredClippedTrap,
    sawUnclippedTrap,
    sawWrappedInline,
    sawLoneWrappedLink,
    sawBrokenLinkInline,
    ignoredClosedDetails,
    sawOpenDetails,
    sawClosedInFlowDetails,
    keptColumnScroll,
    ignoredGrownAfterScroll,
    sawBareAfterScroll,
    ignoredStickyEdge,
    sawPinnedUnderBar,
    sawBareUnderBar,
    ignoredCoveredUnderBar,
    sawSpacedSmall,
    sawOverflow,
    sawContrast,
    sawFadedContrast,
    sawTarget,
    sawFlexSentence,
    sawUnscaled,
    sawTinyText,
    ignoredTwelve,
    ignoredNamedPicture,
    sawNamelessPicture,
  };
};

/* ────────────────────────────────────────────────────────────────────────
   THE REST OF WCAG 2.2 AA THAT A MACHINE CAN ACTUALLY DECIDE

   The probes above cover 1.4.3 (contrast), 1.4.10 (reflow), 2.5.8 (target
   size) and the flex-sentence clipping 1.4.10 lets through. What follows is
   the rest of the AA set that can be judged from the DOM.

   Deliberately NOT attempted, because a pass would be a lie: whether alt text
   DESCRIBES its image (1.1.1), whether a heading is the right heading (2.4.6),
   whether an error message helps (3.3.3), whether focus ORDER is logical
   (2.4.3). Those need a person. This reports the mechanical half and claims
   nothing about the rest.
   ──────────────────────────────────────────────────────────────────────── */

/** 1.1.1, 2.4.4, 4.1.2 — everything interactive or informative has a name. */
window.__names = function () {
  const out = [];

  const nameOf = (el) => {
    const label = el.getAttribute("aria-label");
    if (label && label.trim()) return label.trim();

    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => (document.getElementById(id) || {}).textContent || "")
        .join(" ")
        .trim();
      if (text) return text;
    }

    if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA") {
      if (el.id) {
        const lab = document.querySelector("label[for='" + CSS.escape(el.id) + "']");
        if (lab && lab.textContent.trim()) return lab.textContent.trim();
      }
      const wrapping = el.closest("label");
      if (wrapping && wrapping.textContent.trim()) return wrapping.textContent.trim();
      const ph = el.getAttribute("placeholder");
      // A placeholder is NOT a label — it vanishes the moment you type — but
      // it does identify the field, so it is reported as weak rather than
      // missing. Same for title.
      if (ph && ph.trim()) return { weak: ph.trim(), via: "placeholder" };
    }

    if (el.tagName === "IMG") {
      const alt = el.getAttribute("alt");
      return alt === null ? null : alt; // "" is a valid decorative alt
    }

    const text = (el.textContent || "").trim();
    if (text) return text;

    // A link or button round a picture takes the picture's alt as its name.
    // An empty alt names nothing, so an icon link with one is still reported.
    const pictured = [...el.querySelectorAll("img[alt]")]
      .filter((img) => !img.closest("[aria-hidden='true']"))
      .map((img) => img.getAttribute("alt").trim())
      .filter(Boolean)
      .join(" ");
    if (pictured) return pictured;

    const titled = el.getAttribute("title");
    if (titled && titled.trim()) return { weak: titled.trim(), via: "title" };

    return null;
  };

  const sel =
    'a[href],button,input:not([type="hidden"]),select,textarea,img,[role="button"],[role="link"]';
  document.querySelectorAll(sel).forEach((el) => {
    if (el.closest("[aria-hidden='true']")) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0 && el.tagName !== "INPUT") return;

    const name = nameOf(el);
    const where = (el.className || "").toString().slice(0, 34);
    if (name === null) {
      out.push({ problem: "no accessible name", tag: el.tagName, cls: where });
    } else if (typeof name === "object") {
      out.push({ problem: "named only by " + name.via, tag: el.tagName, cls: where, name: name.weak });
    }
  });
  return out;
};

/** 1.3.1 — heading levels describe a structure, not a font size. */
window.__headings = function () {
  const hs = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter(
    (h) => !h.closest("[aria-hidden='true']") && h.getBoundingClientRect().height > 0,
  );
  const levels = hs.map((h) => ({
    level: Number(h.tagName[1]),
    text: h.textContent.trim().slice(0, 40),
  }));
  const problems = [];
  if (levels.length === 0) return { levels, problems: ["no headings on the page"] };

  const h1s = levels.filter((l) => l.level === 1);
  if (h1s.length === 0) problems.push("no h1");
  if (h1s.length > 1) problems.push(h1s.length + " h1s");

  for (let i = 1; i < levels.length; i++) {
    if (levels[i].level - levels[i - 1].level > 1) {
      problems.push(
        "jumps h" + levels[i - 1].level + " to h" + levels[i].level + ' at "' + levels[i].text + '"',
      );
    }
  }
  return { levels, problems };
};

/** 3.1.1, 2.4.2, 4.1.2 — structural mistakes that break assistive tech. */
window.__structure = function () {
  const problems = [];

  // Focusable inside aria-hidden: reachable by tab, invisible to a reader.
  // The reader announces nothing while focus sits on it.
  const FOCUSABLE =
    'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  document.querySelectorAll("[aria-hidden='true']").forEach((h) => {
    // `inert` removes the subtree from the tab order as well as the tree, so
    // an aria-hidden + inert disclosure is the CORRECT way to park links. The
    // nav's collapsed "More" section is one, and was reported seven times.
    if (h.closest("[inert]")) return;
    /*
      The aria-hidden element ITSELF, as well as what is inside it. This used
      to ask only querySelectorAll, which never returns the element it is
      called on, so `<button aria-hidden="true">` (the worst form of the
      defect: one control, announced as nothing) could not be reported at
      all. Found 2 Dec 2026.
    */
    const focusable = [...(h.matches(FOCUSABLE) ? [h] : []), ...h.querySelectorAll(FOCUSABLE)];
    for (const f of focusable) {
      // tabindex="-1" takes a button or link out of the tab order, which is
      // what axe accepts too. The inbox swipe actions sit aria-hidden with
      // tabIndex -1 until revealed, and were reported here as a defect they
      // are not (AUDIT-REPORT.md, until 21 Nov 2026).
      if (f.getAttribute("tabindex") === "-1") continue;
      problems.push(
        "focusable " + f.tagName.toLowerCase() +
          (f === h ? " is itself aria-hidden " : " inside aria-hidden ") +
          (h.className || "").toString().slice(0, 30),
      );
    }
  });

  // A duplicate id breaks every label-for and aria-labelledby aimed at it.
  const seen = new Map();
  document.querySelectorAll("[id]").forEach((el) => seen.set(el.id, (seen.get(el.id) || 0) + 1));
  for (const [id, n] of seen) if (n > 1) problems.push('id "' + id + '" used ' + n + " times");

  // A positive tabindex reorders the entire page around one element.
  document.querySelectorAll("[tabindex]").forEach((el) => {
    const t = Number(el.getAttribute("tabindex"));
    if (t > 0) problems.push("positive tabindex=" + t + " on " + el.tagName.toLowerCase());
  });

  return {
    lang: document.documentElement.getAttribute("lang"), // 3.1.1
    title: document.title || null, // 2.4.2
    problems,
  };
};

/**
 * 2.4.7 Focus Visible — focusing a control changes how it looks.
 *
 * Focuses each one in turn and compares outline, shadow, border and
 * background before and after. A control that looks identical when focused
 * cannot be tracked by anyone navigating with a keyboard.
 */
window.__focusVisible = function () {
  const out = [];
  const sel =
    'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  const wasActive = document.activeElement;

  /*
    ── WITHOUT DOCUMENT FOCUS THIS MEASURES NOTHING ──
    :focus only matches while the DOCUMENT itself has focus. In a browser pane
    that is hidden or not frontmost, el.focus() sets document.activeElement and
    :focus still does not match — so every control looks identical before and
    after, and this probe reported fourteen failures on a page whose focus
    styles are fine.

    "Cannot measure" and "fails" must never come back looking the same, so it
    refuses rather than guessing. Bring the pane forward to get a real answer;
    the ring's CONTRAST is separately guarded, without a browser, in
    tests/contrast-tokens.test.ts.
  */
  if (!document.hasFocus()) {
    return { measurable: false, why: "the document does not have focus, so :focus never matches" };
  }
  /*
    And even WITH document focus, el.focus() after a pointer interaction does
    not match :focus-visible — Chrome keeps the last input modality, and a
    programmatic focus following a click is treated as pointer focus, which
    draws no ring by design. On the live site this reported 22 controls with
    no ring while three real Tab presses drew a 2px one. So: if the first
    control focused does not match :focus-visible, the answer is "cannot
    measure this way", not "22 failures".
  */
  const first = document.querySelector(sel);
  if (first) {
    first.focus();
    if (!first.matches(":focus-visible")) {
      if (wasActive && wasActive.focus) wasActive.focus();
      return {
        measurable: false,
        why: "programmatic focus is not :focus-visible after a pointer interaction; press Tab and look",
      };
    }
  }

  const snap = (el) => {
    const cs = getComputedStyle(el);
    return [
      cs.outlineStyle,
      cs.outlineWidth,
      cs.outlineColor,
      cs.outlineOffset,
      cs.boxShadow,
      cs.borderColor,
      cs.backgroundColor,
    ].join("|");
  };

  document.querySelectorAll(sel).forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    if (el.closest("[aria-hidden='true']")) return;
    const before = snap(el);
    el.focus();
    if (snap(el) === before) {
      out.push({
        tag: el.tagName,
        cls: (el.className || "").toString().slice(0, 38),
        text: (el.textContent || "").trim().slice(0, 24),
      });
    }
  });

  if (wasActive && wasActive.focus) wasActive.focus();
  return out;
};

/**
 * 1.4.12 Text Spacing — the page survives a reader's own spacing.
 *
 * Applies exactly what the criterion names — line height 1.5em, letter
 * spacing 0.12em, word spacing 0.16em, paragraph spacing 2em — then looks for
 * text now clipped by a fixed height. Restores afterwards.
 */
window.__textSpacing = function () {
  const style = document.createElement("style");
  style.textContent =
    "* { line-height: 1.5em !important; letter-spacing: 0.12em !important;" +
    " word-spacing: 0.16em !important; }\np { margin-bottom: 2em !important; }";
  document.head.appendChild(style);
  void document.body.offsetHeight;

  const clipped = [];
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    // The visually-hidden idiom is a 1px box on purpose. Reporting it as
    // "clipped" is reporting that screen-reader text is not on screen.
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return;
    const cs = getComputedStyle(el);
    if (cs.overflow === "visible" && cs.overflowY === "visible") return;
    // A box that is MEANT to scroll is not clipping anything.
    if (cs.overflowY === "auto" || cs.overflowY === "scroll") return;
    const hasText = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 1,
    );
    if (!hasText) return;
    if (el.scrollHeight > el.clientHeight + 2) {
      clipped.push({
        cls: (el.className || el.tagName).toString().slice(0, 38),
        text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 44),
        scroll: el.scrollHeight,
        client: el.clientHeight,
      });
    }
  });

  style.remove();
  void document.body.offsetHeight;
  return clipped;
};

/**
 * Wait until the page is the PAGE, not its skeleton.
 *
 * ── THIS INVALIDATED A WHOLE SWEEP ──
 * Every route has a loading.tsx now, so a slow render shows a skeleton with
 * real geometry, real colours and no headings. Probes run against that come
 * back beautifully clean — no contrast failures, no small targets, no
 * overflow — because a placeholder has nothing to fail. On a cold dev server
 * the homepage took 16 SECONDS to swap the real content in, and an audit run
 * at t+0 measured bars.
 *
 * So: no measuring until the skeletons are gone and something real is on
 * screen. Resolves with what it waited for, so a caller can tell "ready" from
 * "gave up", because those must never look the same.
 */
window.__ready = async function (timeoutMs) {
  const limit = timeoutMs || 25000;
  const started = Date.now();
  const busy = () =>
    [...document.querySelectorAll('[aria-busy="true"], .pbk')].some(
      (el) => el.getBoundingClientRect().height > 0,
    );
  const hasContent = () =>
    [...document.querySelectorAll("h1,h2,h3,main,article,table,form,input,button")].some(
      (el) => el.getBoundingClientRect().height > 0,
    );

  while (Date.now() - started < limit) {
    // Content is enough. The skeleton is EXCLUDED from every probe rather than
    // waited out, because React will not commit the swap while the document is
    // hidden and a hidden document is the normal case for a driven pane.
    if (hasContent() && document.readyState === "complete") {
      // One more frame, so a swap that just happened has been laid out.
      await new Promise((r) => requestAnimationFrame(() => r()));
      return { ready: true, waitedMs: Date.now() - started };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return {
    ready: false,
    waitedMs: Date.now() - started,
    stillBusy: busy(),
    hasContent: hasContent(),
  };
};

/**
 * 1.4.4 Resize Text — text doubles without losing content or function.
 *
 * Distinct from 1.4.10 Reflow, which is about a narrow viewport. This is a
 * reader who has set a larger default text size, and the failure looks
 * different: not a page that scrolls sideways, but a box with a fixed height
 * that swallows its own text once the text grows.
 *
 * ── THIS PROBE USED TO SIMULATE THE THING IT WAS MEANT TO MEASURE ──
 *
 * It doubled the root AND then set every element's font-size inline to twice
 * its computed px, "because anything sized in px ignores the root". That was
 * a true statement about the stylesheets at the time and exactly the wrong
 * response to it: the workaround made a product whose text did not respond to
 * the root at all produce a full, clean 200% reading. The probe reported on a
 * page that could not happen.
 *
 * On 7 Sep 2026 every font-size in the product became rem, so the root is now
 * the only lever needed. The simulation is gone, and the px case it was
 * papering over is REPORTED instead: `unscaled` lists text that ignored the
 * doubling, which is what a regression back to px looks like from here.
 */
window.__textZoom = function () {
  const before = new Map();
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    const px = parseFloat(getComputedStyle(el).fontSize);
    if (px) before.set(el, px);
  });

  const style = document.createElement("style");
  style.textContent = "html { font-size: 200% !important; }";
  document.head.appendChild(style);
  void document.body.offsetHeight;

  /*
    Text that did not move when the root did is text a reader cannot enlarge.

    ── WHY THE BAR IS 1.1x AND NOT 2x ──
    The first version asked for 1.5x and reported the homepage h1, which is
    `clamp(2.375rem, 6.4vw, 4rem)`. At 1440px that clamp lands on its vw term
    once the root doubles, so it goes 64px -> 92.16px: a 1.44x rise, correctly
    bounded by the viewport, and not a defect in any sense.

    Fluid display type is SUPPOSED to stop growing at some point; a heading
    that reached 128px would be the bug. What 1.4.4 is about is text that
    cannot be enlarged AT ALL, and that has an unmistakable signature -- a px
    value ignores the root completely and comes back at exactly 1.0x. 1.1x
    separates "pinned" from "fluid but capped" without needing to know which
    rule set the size.

    The ratio is reported either way so a borderline case can be judged rather
    than trusted to the threshold.
  */
  const unscaled = [];
  for (const [el, was] of before) {
    const now = parseFloat(getComputedStyle(el).fontSize);
    if (now > was * 1.1) continue;
    // display:none still has a computed font-size. Nobody can read it, so
    // nobody is failed by it — the swipe actions above 768px were reported
    // this way.
    const box = el.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) continue;
    const own = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 1,
    );
    // Only elements holding their own text: a wrapper inherits and would
    // otherwise be reported once per level of nesting.
    if (!own) continue;
    unscaled.push({
      cls: (el.className || el.tagName).toString().slice(0, 38),
      text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 40),
      was,
      now,
      grew: Math.round((now / was) * 100) / 100,
    });
  }

  const clipped = [];
  document.querySelectorAll("*").forEach((el) => {
    if (inSkeleton(el)) return;
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return;
    const cs = getComputedStyle(el);
    if (cs.overflow === "visible" && cs.overflowY === "visible") return;
    if (cs.overflowY === "auto" || cs.overflowY === "scroll") return;
    const hasText = [...el.childNodes].some(
      (n) => n.nodeType === 3 && n.textContent.trim().length > 1,
    );
    if (!hasText) return;
    if (el.scrollHeight > el.clientHeight + 2) {
      clipped.push({
        cls: (el.className || el.tagName).toString().slice(0, 38),
        text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 40),
        scroll: el.scrollHeight,
        client: el.clientHeight,
      });
    }
  });

  style.remove();
  void document.body.offsetHeight;
  return { clipped, unscaled };
};

/* ────────────────────────────────────────────────────────────────────────
   AAA, THE PART A MACHINE CAN DECIDE (added 8 Sep 2026)

   1.4.6 and 2.5.5 are __contrast("AAA") and __targets(44) above. These two
   cover what else in the AAA set is mechanical. Deliberately NOT attempted:
   whether a heading section is well organised (2.4.10), whether an
   abbreviation is expanded (3.1.4), reading level (3.1.5) — those need a
   person, and a pass here would be a lie.
   ──────────────────────────────────────────────────────────────────────── */

/**
 * 2.4.9 Link Purpose (Link Only) — every link's purpose from its text alone.
 *
 * Two failures F84 names: a generic name ("here", "more", "read more",
 * "click", "link", "this"), and the same name pointing at different places on
 * one page, which a screen reader's links list cannot tell apart.
 */
window.__links = function () {
  const GENERIC =
    /^(here|click here|more|read more|learn more|see more|link|this|details|view|go|continue|open)$/i;
  const out = [];
  const byName = new Map();
  document.querySelectorAll("a[href]").forEach((a) => {
    if (inSkeleton(a)) return;
    const r = a.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return;
    const name = (
      a.getAttribute("aria-label") ||
      a.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim();
    if (!name) return; // __names reports the empty ones
    if (GENERIC.test(name)) out.push({ text: name, href: a.getAttribute("href"), why: "generic" });
    const seen = byName.get(name.toLowerCase());
    const href = a.getAttribute("href");
    if (seen && seen !== href) out.push({ text: name, href, also: seen, why: "same name, different place" });
    else if (!seen) byName.set(name.toLowerCase(), href);
  });
  return out;
};

/**
 * 1.4.8 Visual Presentation — the three parts of it that are properties of the
 * page rather than of a mechanism the reader might bring:
 *
 *   - line spacing at least 1.5 within a block of text
 *   - no block of text wider than 80 characters
 *   - text not justified
 *
 * Only BLOCKS of text: elements holding a sentence's worth of their own text
 * (40+ characters). A label, a chip or a button is not a paragraph, and
 * asking 1.5 line-height of a 44px button is asking the wrong question.
 *
 * Width is estimated as characters, not pixels: the criterion is written in
 * glyphs, and a 16px face averages about 0.5em per character in Latin text.
 * The estimate is reported alongside the pixels so a borderline case can be
 * judged rather than trusted.
 */
window.__textBlocks = function () {
  const out = [];
  document.querySelectorAll("p, li, dd, td, blockquote, figcaption, .pbm-bubble, [class*='note'], [class*='help'], [class*='sub']").forEach((el) => {
    if (inSkeleton(el)) return;
    // A heading is not a block of text in 1.4.8's sense: it is set to be read
    // as one line, and 1.5 leading on a 20px h1 is not what the criterion is
    // asking for. The thread subject and the console's empty-state title
    // were reported this way.
    if (/^H[1-6]$/.test(el.tagName) || el.getAttribute("role") === "heading") return;
    /*
      A truncated single line is not a block of text either, for the same
      reason a heading is not: 1.4.8 is about prose somebody reads across
      several lines, and `white-space: nowrap` with an ellipsis can only ever
      be one. Its line-height is a row height, not leading.

      The case is .pshot-row-preview — the fake message previews inside the
      marketing page's product shot, set at 1.4 and clipped with an ellipsis.
      Reported on 11 Sep 2026 as failing the 1.5 leading rule, which it is not
      subject to; "fixing" it would have changed a decorative mock to satisfy
      a criterion that does not reach it.

      Deliberately narrow: nowrap ALONE is not enough, because a nowrap block
      with no clipping really does overflow and is worth reporting. The
      ellipsis or the hidden overflow is what makes it a single clipped line
      by design.
    */
    const csEarly = getComputedStyle(el);
    const clippedLine =
      csEarly.whiteSpace === "nowrap" &&
      (csEarly.textOverflow === "ellipsis" || csEarly.overflow === "hidden");
    if (clippedLine) return;
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (own.length < 40) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return;
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.fontSize);
    const lh = cs.lineHeight === "normal" ? px * 1.2 : parseFloat(cs.lineHeight);
    const ratioLh = Math.round((lh / px) * 100) / 100;
    const chars = Math.round(r.width / (px * 0.5));
    const rec = {
      cls: (el.className || el.tagName).toString().slice(0, 30),
      text: own.slice(0, 40),
      lineHeight: ratioLh,
      widthPx: Math.round(r.width),
      widthCh: chars,
      justify: cs.textAlign === "justify",
    };
    if (ratioLh < 1.5 || chars > 80 || rec.justify) out.push(rec);
  });
  return out;
};

/**
 * 1.4.11 Non-text Contrast — the ICONS. Every SVG inside a control, measured
 * as its stroke/fill (currentColor, so the control's computed color) against
 * the ground behind the control. AA asks 3:1; there is no AAA icon
 * criterion, so `strong` is also reported at 4.5:1 for anyone holding icons
 * to the text bar — Jordan's "icons are not accessible" on 8 Sep 2026 was
 * about the thread header's row of grey glyphs on a dark card.
 *
 * Decorative icons beside a text label are skipped: the label carries the
 * meaning and the icon is exempt as decoration. An icon that IS the control's
 * only visible content is what this measures.
 */
window.__icons = function (min) {
  const MIN = min || 3;
  const out = [];
  document.querySelectorAll("button, a, [role='button'], summary").forEach((ctl) => {
    if (inSkeleton(ctl)) return;
    const svg = ctl.querySelector("svg");
    if (!svg) return;
    const label = (ctl.textContent || "").replace(/\s+/g, " ").trim();
    if (label.length > 0) return; // labelled control: the icon decorates
    const r = ctl.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return;
    if (offCanvasClosed(ctl, document.documentElement.clientWidth)) return;
    const cs = getComputedStyle(ctl);
    if (cs.visibility === "hidden" || cs.opacity === "0" || cs.display === "none") return;
    const ink = parse(getComputedStyle(svg).color);
    if (!ink) throw new Error("unparsed icon colour on " + (ctl.className || ctl.tagName));
    const bg = ground(ctl, ink);
    const got = ratio(over(ink, bg), bg);
    if (got < MIN) {
      out.push({
        cls: (ctl.className || ctl.tagName).toString().slice(0, 34),
        name: ctl.getAttribute("aria-label") || ctl.getAttribute("title") || "(no name)",
        got: Math.round(got * 100) / 100,
        need: MIN,
        w: Math.round(r.width),
        h: Math.round(r.height),
        disabled: ctl.disabled === true || undefined,
      });
    }
  });
  return out;
};

/**
 * Everything above, for one page, in one call.
 *
 * Async, and it waits first. A synchronous version measured skeletons.
 */
window.__audit = async function () {
  const ready = await window.__ready();
  const o = window.__overflow();
  const t = window.__targets();
  const s = window.__structure();
  const h = window.__headings();
  return {
    // First, so a reader sees it before the findings. A result measured
    // against a skeleton is worse than no result.
    ready,
    selftest: window.__selftest(),
    reflow: { clipped: o.clipped, loose: o.loose },
    contrast: window.__contrast(),
    targets: t.failing,
    smallButSpaced: t.exemptButSmall.map((x) => x.cls + " " + x.w + "x" + x.h),
    flexSentences: window.__flexSentences(),
    names: window.__names(),
    headings: h.problems,
    structure: s.problems,
    lang: s.lang,
    title: s.title,
    focusVisible: window.__focusVisible(),
    minText: window.__minText(),
    textSpacing: window.__textSpacing(),
  };
};

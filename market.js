/* The hero illustration: one simulated 15-minute yes-or-no contract.

   Model. The underlying is a driftless random walk x(t), scaled so that the
   whole window has unit variance. The contract pays 100 cents if x ends above
   zero. With a fraction `left` of the window remaining, the distance still to
   travel is normal with variance `left`, so fair value is

       P(finish above) = Phi( x / sqrt(left) )

   which is why the line swings harder as the clock runs down. Quotes are posted
   either side of the previous step's fair value, so they are always one step
   stale, and the gap widens by the same 1/sqrt(left) factor to keep pace with
   the swings. A fill happens when fair value moves through a stale quote.
   Nothing here is real market data. */

var MARKET_STEPS = 90; // ten-second steps across fifteen minutes
var MARKET_HALF_SPREAD = 6; // cents at the open; widens toward settlement
var MARKET_MAX_HALF_SPREAD = 12;
var MARKET_FIRST_SEED = 1374;

function marketRandom(seed) {
  var s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    var t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function marketNormalCdf(z) {
  var t = 1 / (1 + 0.2316419 * Math.abs(z));
  var d = 0.3989423 * Math.exp((-z * z) / 2);
  var p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

function simulateMarket(seed) {
  var rand = marketRandom(seed);
  var N = MARKET_STEPS;
  var gauss = function () {
    var u = 0;
    while (u === 0) u = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  var clamp = function (c) {
    return Math.max(1, Math.min(99, c));
  };

  var x = 0;
  var fair = [50];
  var bid = [null];
  var ask = [null];
  var fills = [];
  var quoteUntil = N - 3; // quotes come down before settlement

  for (var i = 1; i <= N; i++) {
    x += gauss() / Math.sqrt(N);
    var left = (N - i) / N;
    var value = i === N ? (x > 0 ? 100 : 0) : 100 * marketNormalCdf(x / Math.sqrt(left));
    fair.push(value);

    if (i > quoteUntil) {
      bid.push(null);
      ask.push(null);
      continue;
    }

    var anchor = Math.round(fair[i - 1]);
    var leftAtQuote = (N - i + 1) / N;
    var half = Math.min(MARKET_MAX_HALF_SPREAD, Math.round(MARKET_HALF_SPREAD / Math.sqrt(leftAtQuote)));
    var b = clamp(anchor - half);
    var a = clamp(anchor + half);
    bid.push(b);
    ask.push(a);

    var noise = rand();
    if (value < b) fills.push({ step: i, price: b });
    else if (value > a) fills.push({ step: i, price: a });
    else if (noise < 0.02) fills.push({ step: i, price: b });
    else if (noise > 0.98) fills.push({ step: i, price: a });
  }

  return { fair: fair, bid: bid, ask: ask, fills: fills, yes: x > 0 };
}

(function () {
  var root = document.querySelector("[data-market]");
  if (!root) return;

  var stage = root.querySelector("[data-market-stage]");
  var clock = root.querySelector("[data-market-clock]");
  var runButton = root.querySelector("[data-market-run]");
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var NS = "http://www.w3.org/2000/svg";
  var N = MARKET_STEPS;
  var DURATION = 7000;
  var COLORS = { rule: "#c5d2c6", gold: "#c9981a", red: "#bf2f3a", green: "#17694a", ink: "#10241c", sheet: "#fbfcf8" };

  var sim = simulateMarket(MARKET_FIRST_SEED);
  var progress = 0;
  var frame = 0;
  var clipRect = null;
  var settleDot = null;
  var plot = null;

  function el(name, attrs, parent) {
    var node = document.createElementNS(NS, name);
    for (var key in attrs) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function build() {
    var W = Math.max(280, Math.round(stage.clientWidth));
    var narrow = W < 520;
    var H = narrow ? 250 : Math.max(280, Math.min(360, Math.round(W * 0.4)));
    var pad = { l: 44, r: narrow ? 8 : 14, t: 10, b: 28 };
    var innerW = W - pad.l - pad.r;
    var innerH = H - pad.t - pad.b;
    var X = function (i) {
      return pad.l + (i / N) * innerW;
    };
    var Y = function (cents) {
      return pad.t + (1 - cents / 100) * innerH;
    };
    plot = { left: pad.l, width: innerW };

    stage.textContent = "";
    var svg = el("svg", { viewBox: "0 0 " + W + " " + H, width: W, height: H, "aria-hidden": "true" }, stage);

    [0, 25, 50, 75, 100].forEach(function (level) {
      el("line", { x1: pad.l, x2: W - pad.r, y1: Y(level), y2: Y(level), stroke: COLORS.rule, "stroke-width": 1 }, svg);
      var label = el("text", { x: pad.l - 9, y: Y(level), dy: "0.35em", "text-anchor": "end" }, svg);
      label.textContent = level + "¢";
    });

    [
      [0, "15:00", "start"],
      [N / 3, "10:00", "middle"],
      [(2 * N) / 3, "5:00", "middle"],
      [N, "Settles", "end"],
    ].forEach(function (tick) {
      var label = el("text", { x: X(tick[0]), y: H - 7, "text-anchor": tick[2] }, svg);
      label.textContent = tick[1];
    });

    var clip = el("clipPath", { id: "market-clip" }, el("defs", {}, svg));
    clipRect = el("rect", { x: pad.l - 8, y: 0, width: 0, height: H }, clip);
    var drawn = el("g", { "clip-path": "url(#market-clip)" }, svg);

    function steps(series) {
      var d = "";
      var open = false;
      for (var i = 1; i <= N; i++) {
        if (series[i] === null) break;
        d += (open ? "L" : "M") + X(i - 1).toFixed(1) + " " + Y(series[i]).toFixed(1);
        d += "L" + X(i).toFixed(1) + " " + Y(series[i]).toFixed(1);
        open = true;
      }
      return d;
    }

    el("path", { d: steps(sim.ask), fill: "none", stroke: COLORS.red, "stroke-width": 1.5 }, drawn);
    el("path", { d: steps(sim.bid), fill: "none", stroke: COLORS.green, "stroke-width": 1.5 }, drawn);

    var fairPath = sim.fair
      .map(function (cents, i) {
        return (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(cents).toFixed(1);
      })
      .join("");
    el("path", { d: fairPath, fill: "none", stroke: COLORS.gold, "stroke-width": 2.75, "stroke-linejoin": "round", "stroke-linecap": "round" }, drawn);

    sim.fills.forEach(function (fill) {
      el("circle", { cx: X(fill.step), cy: Y(fill.price), r: 4, fill: COLORS.ink, stroke: COLORS.sheet, "stroke-width": 1.5 }, drawn);
    });

    settleDot = el("circle", { cx: X(N), cy: Y(sim.yes ? 100 : 0), r: 6, fill: COLORS.gold, stroke: COLORS.ink, "stroke-width": 1.5, opacity: 0 }, svg);

    paint();
  }

  function paint() {
    if (!clipRect) return;
    var done = progress >= 1;
    clipRect.setAttribute("width", (8 + progress * plot.width + (done ? 16 : 0)).toFixed(1));
    settleDot.setAttribute("opacity", done ? 1 : 0);

    if (done) {
      clock.textContent = sim.yes ? "Settled yes, pays 100¢" : "Settled no, pays 0¢";
    } else {
      var seconds = Math.round((1 - progress) * 900);
      var rest = seconds % 60;
      clock.textContent = Math.floor(seconds / 60) + ":" + (rest < 10 ? "0" : "") + rest + " left";
    }
  }

  function play() {
    cancelAnimationFrame(frame);
    if (reduceMotion) {
      progress = 1;
      paint();
      return;
    }
    var began = null;
    progress = 0;
    var tick = function (now) {
      if (began === null) began = now;
      progress = Math.min(1, (now - began) / DURATION);
      paint();
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  build();

  // Start drawing once the chart is actually on screen.
  if ("IntersectionObserver" in window && !reduceMotion) {
    var seen = new IntersectionObserver(
      function (entries) {
        if (entries[0].isIntersecting) {
          seen.disconnect();
          play();
        }
      },
      { threshold: 0.35 }
    );
    seen.observe(stage);
  } else {
    play();
  }

  runButton.addEventListener("click", function () {
    sim = simulateMarket(Math.floor(Math.random() * 4294967295));
    build();
    play();
  });

  var lastWidth = stage.clientWidth;
  window.addEventListener("resize", function () {
    if (stage.clientWidth === lastWidth) return;
    lastWidth = stage.clientWidth;
    build();
  });
})();

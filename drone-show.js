(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // DOM elements & Canvas setup
  // ---------------------------------------------------------------------------
  const canvas = document.getElementById("scene");
  const ctx = canvas.getContext("2d", { alpha: false });

  const welcomeEl = document.getElementById("welcome");
  const welcomeNameInput = document.getElementById("welcomeName");
  const welcomeChooseBtn = document.getElementById("welcomeChooseBtn");
  const photoInput = document.getElementById("photoInput");

  const controlsEl = document.getElementById("controls");
  const btnPhoto = document.getElementById("btnPhoto");
  const btnName = document.getElementById("btnName");
  const btnReplay = document.getElementById("btnReplay");
  const btnSave = document.getElementById("btnSave");
  const btnSound = document.getElementById("btnSound");
  const iconSoundOn = document.getElementById("iconSoundOn");
  const iconSoundOff = document.getElementById("iconSoundOff");

  // ---------------------------------------------------------------------------
  // Math & utility helpers
  // ---------------------------------------------------------------------------
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smoothstep = (x) => {
    const t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  };
  const smootherstep = (x) => {
    const t = clamp(x, 0, 1);
    return t * t * t * (t * (6 * t - 15) + 10);
  };

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const sorted = Array.from(arr).sort((a, b) => a - b);
    const idx = clamp((sorted.length - 1) * p, 0, sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function rgbToHueSat(r, g, b) {
    const rf = r / 255;
    const gf = g / 255;
    const bf = b / 255;
    const max = Math.max(rf, gf, bf);
    const min = Math.min(rf, gf, bf);
    const d = max - min;
    const sat = max === 0 ? 0 : d / max;
    let hue = 0;
    if (d > 0) {
      if (max === rf) hue = ((gf - bf) / d) % 6;
      else if (max === gf) hue = (bf - rf) / d + 2;
      else hue = (rf - gf) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }
    return { hue, sat };
  }

  // ---------------------------------------------------------------------------
  // Application State
  // ---------------------------------------------------------------------------
  const LOOP_DURATION = 27.0;
  const DEFAULT_NAME = "Happy Birthday";

  const params = new URLSearchParams(window.location.search);
  const urlPhoto = params.get("photo");
  const urlName = params.get("name");

  let W = window.innerWidth;
  let H = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  let horizon = H * 0.965;

  // Resolve initial name: ?name= > localStorage > default
  function loadInitialName() {
    if (urlName !== null) return urlName.slice(0, 24);
    const stored = localStorage.getItem("droneShowName");
    if (stored !== null) return stored.slice(0, 24);
    return DEFAULT_NAME;
  }

  let currentName = loadInitialName();
  let currentPhotoSrc = urlPhoto || (typeof window.PHOTO_SRC === "string" && window.PHOTO_SRC.length > 0 ? window.PHOTO_SRC : null);
  let loadedImage = null;

  // Pre-rendered skyline offscreen canvas
  let skylineCanvas = null;

  // Built drone show data
  let drones = [];
  let faceMeta = null; // { left, top, width, height, cx, cy, rx, ry, avgSkin, portraitLeft, portraitTop, portraitW, portraitH }

  // Show playback clock
  let showTime = 0;
  let lastFrameMs = performance.now();

  // Idle timer for control bar
  let idleTimer = null;

  // ---------------------------------------------------------------------------
  // Skyline pre-rendering (Section 1)
  // ---------------------------------------------------------------------------
  function buildSkyline() {
    skylineCanvas = document.createElement("canvas");
    skylineCanvas.width = Math.max(1, Math.round(W * dpr));
    skylineCanvas.height = Math.max(1, Math.round(H * dpr));
    const sctx = skylineCanvas.getContext("2d");
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    horizon = H * 0.965;

    // Faint city glow behind the buildings
    const glow = sctx.createLinearGradient(0, H * 0.80, 0, horizon);
    glow.addColorStop(0, "rgba(70, 35, 90, 0)");
    glow.addColorStop(1, "rgba(90, 45, 80, 0.45)");
    sctx.fillStyle = glow;
    sctx.fillRect(0, H * 0.80, W, horizon - H * 0.80);

    // Deterministic-feel random buildings across the width
    const widthScale = clamp(W / 1100, 0.45, 1);
    const maxHeightFactor = W > H ? 0.10 : 0.07;

    let x = 0;
    while (x < W) {
      const bw = (18 + Math.random() * 55) * widthScale;
      const r = Math.random();
      const bh = H * (0.03 + r * r * maxHeightFactor);
      const by = horizon - bh;

      sctx.fillStyle = "#030306";
      sctx.fillRect(x, by, bw + 0.5, bh + 1);

      // 12% of buildings get a 2px antenna of height 2.5% H
      if (Math.random() < 0.12) {
        const ah = H * 0.025;
        sctx.fillRect(x + bw * 0.5 - 1, by - ah, 2, ah);
      }

      // Windows on a 6x7 px grid, 6% lit as 2x2 px dots
      for (let wy = by + 4; wy < horizon - 4; wy += 7) {
        for (let wx = x + 3; wx < x + bw - 4; wx += 6) {
          if (Math.random() < 0.06) {
            const gVal = Math.round(190 + Math.random() * 50);
            const alpha = (0.25 + Math.random() * 0.35).toFixed(2);
            sctx.fillStyle = `rgba(255, ${gVal}, 120, ${alpha})`;
            sctx.fillRect(wx, wy, 2, 2);
          }
        }
      }

      x += bw;
    }

    // Solid black below the horizon base line
    sctx.fillStyle = "#030306";
    sctx.fillRect(0, horizon, W, H - horizon + 2);
  }

  // ---------------------------------------------------------------------------
  // Photo Analysis & Portrait Extraction (Section 2)
  // ---------------------------------------------------------------------------
  function imageToCanvas(img, targetW, cropRect) {
    const sw = cropRect ? cropRect.w : img.width;
    const sh = cropRect ? cropRect.h : img.height;
    const sx = cropRect ? cropRect.x : 0;
    const sy = cropRect ? cropRect.y : 0;

    const aw = targetW;
    const ah = Math.max(1, Math.round((sh * aw) / sw));
    const c = document.createElement("canvas");
    c.width = aw;
    c.height = ah;
    const cctx = c.getContext("2d", { willReadFrequently: true });
    cctx.drawImage(img, sx, sy, sw, sh, 0, 0, aw, ah);
    return { canvas: c, aw, ah, data: cctx.getImageData(0, 0, aw, ah).data };
  }

  // k-means (k=4, 10 iterations) on border RGB samples, dropping clusters < 10%
  function learnBackgroundClusters(data, aw, ah) {
    const samples = [];
    const upperLimit = Math.floor(ah * 0.62);

    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const isTop = y < 3;
        const isSide = y < upperLimit && (x < 3 || x >= aw - 3);
        if (!isTop && !isSide) continue;
        const i = (y * aw + x) * 4;
        if (data[i + 3] < 128) continue;
        samples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }

    if (samples.length === 0) {
      return { clusters: [[0, 0, 0]], tol: 32 };
    }

    const k = Math.min(4, samples.length);
    const centroids = [];
    for (let c = 0; c < k; c++) {
      const idx = Math.floor((c * samples.length) / k);
      centroids.push([...samples[idx]]);
    }

    const assign = new Int32Array(samples.length);
    for (let iter = 0; iter < 10; iter++) {
      const sumR = new Float64Array(k);
      const sumG = new Float64Array(k);
      const sumB = new Float64Array(k);
      const count = new Int32Array(k);

      for (let s = 0; s < samples.length; s++) {
        const [r, g, b] = samples[s];
        let best = 0;
        let bestD = Infinity;
        for (let c = 0; c < k; c++) {
          const dr = r - centroids[c][0];
          const dg = g - centroids[c][1];
          const db = b - centroids[c][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        assign[s] = best;
        sumR[best] += r;
        sumG[best] += g;
        sumB[best] += b;
        count[best]++;
      }

      for (let c = 0; c < k; c++) {
        if (count[c] > 0) {
          centroids[c][0] = sumR[c] / count[c];
          centroids[c][1] = sumG[c] / count[c];
          centroids[c][2] = sumB[c] / count[c];
        }
      }
    }

    const counts = new Int32Array(k);
    for (let s = 0; s < samples.length; s++) counts[assign[s]]++;

    let clusters = [];
    for (let c = 0; c < k; c++) {
      if (counts[c] >= samples.length * 0.1) {
        clusters.push(centroids[c]);
      }
    }
    if (clusters.length === 0) {
      // Fallback: keep largest cluster
      let bestC = 0;
      for (let c = 1; c < k; c++) if (counts[c] > counts[bestC]) bestC = c;
      clusters.push(centroids[bestC]);
    }

    // Compute 85th percentile of samples' bgDist
    const sampleDists = new Float32Array(samples.length);
    for (let s = 0; s < samples.length; s++) {
      const [r, g, b] = samples[s];
      let minD = Infinity;
      for (let c = 0; c < clusters.length; c++) {
        const dr = r - clusters[c][0];
        const dg = g - clusters[c][1];
        const db = b - clusters[c][2];
        const d = Math.sqrt(dr * dr + dg * dg + db * db);
        if (d < minD) minD = d;
      }
      sampleDists[s] = minD;
    }
    const spread = percentile(sampleDists, 0.85);
    const tol = clamp(spread * 1.6 + 16, 24, 72);

    return { clusters, tol };
  }

  function computeBgDistances(data, aw, ah, clusters) {
    const n = aw * ah;
    const dists = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      if (data[i + 3] < 128) {
        dists[p] = 0;
        continue;
      }
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      let minD = Infinity;
      for (let c = 0; c < clusters.length; c++) {
        const dr = r - clusters[c][0];
        const dg = g - clusters[c][1];
        const db = b - clusters[c][2];
        const d = Math.sqrt(dr * dr + dg * dg + db * db);
        if (d < minD) minD = d;
      }
      dists[p] = minD;
    }
    return dists;
  }

  // Flood-fill from all four borders, never entering the protected oval, then keep largest connected piece
  function extractSubjectMask(data, aw, ah, bgDist, tol, protCx, protCy, protRx, protRy) {
    const n = aw * ah;
    const isBg = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;

    const inProtected = (x, y) => {
      const dx = (x - protCx) / protRx;
      const dy = (y - protCy) / protRy;
      return dx * dx + dy * dy <= 1;
    };

    const tryEnqueue = (x, y) => {
      const p = y * aw + x;
      if (isBg[p]) return;
      if (data[p * 4 + 3] < 128) {
        isBg[p] = 1;
        queue[tail++] = p;
        return;
      }
      if (!inProtected(x, y) && bgDist[p] < tol) {
        isBg[p] = 1;
        queue[tail++] = p;
      }
    };

    for (let x = 0; x < aw; x++) {
      tryEnqueue(x, 0);
      tryEnqueue(x, ah - 1);
    }
    for (let y = 1; y < ah - 1; y++) {
      tryEnqueue(0, y);
      tryEnqueue(aw - 1, y);
    }

    while (head < tail) {
      const p = queue[head++];
      const x = p % aw;
      const y = (p - x) / aw;
      if (x > 0) tryEnqueue(x - 1, y);
      if (x < aw - 1) tryEnqueue(x + 1, y);
      if (y > 0) tryEnqueue(x, y - 1);
      if (y < ah - 1) tryEnqueue(x, y + 1);
    }

    // Keep only the largest connected foreground component
    const visited = new Uint8Array(n);
    const compQueue = new Int32Array(n);
    let bestComp = null;
    let bestSize = 0;

    for (let start = 0; start < n; start++) {
      if (isBg[start] || visited[start] || data[start * 4 + 3] < 128) continue;
      let ch = 0;
      let ct = 0;
      compQueue[ct++] = start;
      visited[start] = 1;

      while (ch < ct) {
        const p = compQueue[ch++];
        const x = p % aw;
        const y = (p - x) / aw;
        const neighbors = [];
        if (x > 0) neighbors.push(p - 1);
        if (x < aw - 1) neighbors.push(p + 1);
        if (y > 0) neighbors.push(p - aw);
        if (y < ah - 1) neighbors.push(p + aw);
        for (let k = 0; k < neighbors.length; k++) {
          const np = neighbors[k];
          if (!visited[np] && !isBg[np] && data[np * 4 + 3] >= 128) {
            visited[np] = 1;
            compQueue[ct++] = np;
          }
        }
      }

      if (ct > bestSize) {
        bestSize = ct;
        bestComp = compQueue.slice(0, ct);
      }
    }

    const mask = new Uint8Array(n);
    if (bestComp) {
      for (let i = 0; i < bestComp.length; i++) mask[bestComp[i]] = 1;
    }
    return { mask, ratio: bestSize / n };
  }

  // Face finding in YCbCr space (or brightness fallback for B&W photos)
  function findFace(data, aw, ah, subjectMask) {
    const n = aw * ah;
    let subjMinY = ah;
    let subjMaxY = 0;
    let chromaSum = 0;
    let subjCount = 0;

    const skinCand = [];
    const lum = new Float32Array(n);

    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const p = y * aw + x;
        const i = p * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const Y = 0.299 * r + 0.587 * g + 0.114 * b;
        lum[p] = Y;

        if (!subjectMask[p]) continue;
        subjCount++;
        if (y < subjMinY) subjMinY = y;
        if (y > subjMaxY) subjMaxY = y;

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        chromaSum += maxC - minC;

        const Cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b;
        const Cr = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
        if (Y > 30 && Cr > 136 && Cr < 178 && Cb > 80 && Cb < 132 && r > b) {
          skinCand.push(p);
        }
      }
    }

    const meanChroma = subjCount > 0 ? chromaSum / subjCount : 0;
    const isBW = meanChroma < 16;
    const blobMask = new Uint8Array(n);

    if (!isBW && skinCand.length > 20) {
      const skinLums = skinCand.map((p) => lum[p]);
      const thresh = 0.55 * percentile(skinLums, 0.90);
      for (let k = 0; k < skinCand.length; k++) {
        const p = skinCand[k];
        if (lum[p] > thresh) blobMask[p] = 1;
      }
    } else {
      // Black-and-white / low-chroma photo fallback
      const upperLimit = subjMinY + (subjMaxY - subjMinY) * 0.70;
      const upperLums = [];
      for (let y = subjMinY; y <= upperLimit; y++) {
        for (let x = 0; x < aw; x++) {
          const p = y * aw + x;
          if (subjectMask[p]) upperLums.push(lum[p]);
        }
      }
      const thresh = percentile(upperLums, 0.62);
      for (let y = subjMinY; y <= upperLimit; y++) {
        for (let x = 0; x < aw; x++) {
          const p = y * aw + x;
          if (subjectMask[p] && lum[p] > thresh) blobMask[p] = 1;
        }
      }
    }

    // Connected blobs
    const minBlobSize = Math.max(30, 0.0004 * n);
    const visited = new Uint8Array(n);
    const q = new Int32Array(n);
    let bestScore = -1;
    let bestBlob = null;

    for (let start = 0; start < n; start++) {
      if (!blobMask[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = start;
      visited[start] = 1;

      let minX = aw, maxX = 0, minY = ah, maxY = 0;
      let sumX = 0, sumY = 0;
      let touchesEdge = false;

      while (head < tail) {
        const p = q[head++];
        const x = p % aw;
        const y = (p - x) / aw;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        sumY += y;
        if (x === 0 || x === aw - 1 || y === 0 || y === ah - 1) touchesEdge = true;

        if (x > 0 && blobMask[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; q[tail++] = p - 1; }
        if (x < aw - 1 && blobMask[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; q[tail++] = p + 1; }
        if (y > 0 && blobMask[p - aw] && !visited[p - aw]) { visited[p - aw] = 1; q[tail++] = p - aw; }
        if (y < ah - 1 && blobMask[p + aw] && !visited[p + aw]) { visited[p + aw] = 1; q[tail++] = p + aw; }
      }

      if (tail < minBlobSize) continue;

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const aspect = bh / bw;
      const fillRatio = tail / (bw * bh);

      const shapeAspect = aspect >= 0.7 && aspect <= 3 ? 1 : 0.35;
      const shapeFill = fillRatio > 0.4 ? 1 : fillRatio > 0.25 ? 0.6 : 0.3;
      const shape = shapeAspect * shapeFill;

      const edgePenalty = touchesEdge ? 0.12 : 1;
      const sizePenalty = tail > 0.25 * n ? 0.1 : 1;

      const cx = sumX / tail;
      const cy = sumY / tail;
      const centrality = clamp(1 - Math.abs(cx / aw - 0.5) * 1.4, 0.2, 1);
      const subjSpan = Math.max(1, subjMaxY - subjMinY);
      const topCloseness = clamp(1 - 0.65 * ((cy - subjMinY) / subjSpan), 0.2, 1);

      const score = Math.sqrt(tail) * shape * edgePenalty * sizePenalty * centrality * topCloseness;
      if (score > bestScore) {
        bestScore = score;
        bestBlob = { pixels: q.slice(0, tail), minY, maxY };
      }
    }

    if (!bestBlob) {
      // Fallback face box in upper-centre of subject
      const fw = aw * 0.28;
      const fh = fw * 1.32;
      const fx = (aw - fw) * 0.5;
      const fy = subjMinY + Math.max(0, (subjMaxY - subjMinY) * 0.08);
      return {
        x: fx, y: fy, w: fw, h: fh,
        cx: fx + fw / 2, cy: fy + fh / 2,
        rx: (fw / 2) * 1.06, ry: (fh / 2) * 1.06,
      };
    }

    // Size the face from the TOP 45% of rows of the best blob
    const topCutoff = bestBlob.minY + (bestBlob.maxY - bestBlob.minY) * 0.45;
    const rowMin = new Map();
    const rowMax = new Map();

    for (let i = 0; i < bestBlob.pixels.length; i++) {
      const p = bestBlob.pixels[i];
      const x = p % aw;
      const y = (p - x) / aw;
      if (y > topCutoff) continue;
      if (!rowMin.has(y) || x < rowMin.get(y)) rowMin.set(y, x);
      if (!rowMax.has(y) || x > rowMax.get(y)) rowMax.set(y, x);
    }

    const rowWidths = [];
    const rowCenters = [];
    rowMin.forEach((minX, y) => {
      const maxX = rowMax.get(y);
      rowWidths.push(maxX - minX + 1);
      rowCenters.push((minX + maxX) * 0.5);
    });

    const faceW = Math.max(24, percentile(rowWidths, 0.70));
    const faceH = 1.32 * faceW;
    const centerX = rowCenters.reduce((a, b) => a + b, 0) / Math.max(1, rowCenters.length);
    const faceX = centerX - faceW * 0.5;
    const faceY = bestBlob.minY - 0.08 * faceW;

    return {
      x: faceX,
      y: faceY,
      w: faceW,
      h: faceH,
      cx: faceX + faceW * 0.5,
      cy: faceY + faceH * 0.5,
      rx: faceW * 0.5 * 1.06,
      ry: faceH * 0.5 * 1.06,
    };
  }

  function makeSoftBustOval(aw, ah, face) {
    const mask = new Uint8Array(aw * ah);
    const headCx = face.cx;
    const headCy = face.cy;
    const headRx = face.rx * 1.35;
    const headRy = face.ry * 1.3;

    const shCx = face.cx;
    const shCy = face.cy + face.h * 1.25;
    const shRx = face.w * 1.9;
    const shRy = face.h * 1.4;

    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const hdx = (x - headCx) / headRx;
        const hdy = (y - headCy) / headRy;
        const sdx = (x - shCx) / shRx;
        const sdy = (y - shCy) / shRy;
        if (hdx * hdx + hdy * hdy <= 1 || sdx * sdx + sdy * sdy <= 1) {
          mask[y * aw + x] = 1;
        }
      }
    }
    return mask;
  }

  function analyzePhoto(img) {
    // Initial 360px wide pass
    let { aw, ah, data } = imageToCanvas(img, 360, null);
    let { clusters, tol } = learnBackgroundClusters(data, aw, ah);
    let bgDist = computeBgDistances(data, aw, ah, clusters);

    let pass1 = extractSubjectMask(
      data, aw, ah, bgDist, tol,
      0.50 * aw, 0.42 * ah, 0.13 * aw, 0.18 * ah
    );
    let firstMask = pass1.mask;
    if (pass1.ratio < 0.05 || pass1.ratio > 0.92) {
      // If background separation failed on first pass, search whole opaque photo for face
      firstMask = new Uint8Array(aw * ah);
      for (let p = 0; p < aw * ah; p++) {
        if (data[p * 4 + 3] >= 128) firstMask[p] = 1;
      }
    }

    let face = findFace(data, aw, ah, firstMask);

    // c) Small person check: crop original photo and redo (a) and (b) once
    if (face.h < 0.24 * ah && face.w < 0.26 * aw) {
      const scaleOrig = img.width / aw;
      const fwOrig = face.w * scaleOrig;
      const fhOrig = face.h * scaleOrig;
      const fxOrig = face.x * scaleOrig;
      const fyOrig = face.y * scaleOrig;

      const cropW = Math.min(img.width, 3.6 * fwOrig);
      const cropH = Math.min(img.height, 3.3 * fhOrig);
      const cropX = clamp(fxOrig + fwOrig * 0.5 - cropW * 0.5, 0, Math.max(0, img.width - cropW));
      const cropY = clamp(fyOrig - 0.75 * fhOrig, 0, Math.max(0, img.height - cropH));

      const cropped = imageToCanvas(img, 360, { x: cropX, y: cropY, w: cropW, h: cropH });
      aw = cropped.aw;
      ah = cropped.ah;
      data = cropped.data;

      ({ clusters, tol } = learnBackgroundClusters(data, aw, ah));
      bgDist = computeBgDistances(data, aw, ah, clusters);
      pass1 = extractSubjectMask(
        data, aw, ah, bgDist, tol,
        0.50 * aw, 0.42 * ah, 0.13 * aw, 0.18 * ah
      );
      firstMask = pass1.mask;
      if (pass1.ratio < 0.05 || pass1.ratio > 0.92) {
        firstMask = new Uint8Array(aw * ah);
        for (let p = 0; p < aw * ah; p++) {
          if (data[p * 4 + 3] >= 128) firstMask[p] = 1;
        }
      }
      face = findFace(data, aw, ah, firstMask);
    }

    // Final background pass protected by 1.2x the face oval
    const finalPass = extractSubjectMask(
      data, aw, ah, bgDist, tol,
      face.cx, face.cy, face.rx * 1.2, face.ry * 1.2
    );
    let subjectMask = finalPass.mask;
    let usedFallbackOval = false;
    if (finalPass.ratio < 0.05 || finalPass.ratio > 0.92) {
      subjectMask = makeSoftBustOval(aw, ah, face);
      usedFallbackOval = true;
    }

    // d) Exposure normalization inside the subject
    const n = aw * ah;
    const rawL = new Float32Array(n);
    const subjL = [];
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      const l = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
      rawL[p] = l;
      if (subjectMask[p]) subjL.push(l);
    }

    const p2 = percentile(subjL, 0.02);
    const p985 = Math.max(p2 + 0.05, percentile(subjL, 0.985));

    const stretchedL = new Float32Array(n);
    const faceStretchedL = [];
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const p = y * aw + x;
        const s = clamp((rawL[p] - p2) / (p985 - p2), 0, 1);
        stretchedL[p] = s;
        if (subjectMask[p]) {
          const dx = (x - face.cx) / face.rx;
          const dy = (y - face.cy) / face.ry;
          if (dx * dx + dy * dy <= 1) faceStretchedL.push(s);
        }
      }
    }

    const p60Face = clamp(percentile(faceStretchedL, 0.60), 0.05, 0.95);
    const gamma = Math.log(0.66) / Math.log(p60Face);

    const rgb = new Float32Array(n * 3);
    const normL = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      const newL = Math.pow(stretchedL[p], gamma);
      normL[p] = newL;
      const oldL = rawL[p];
      const i = p * 4;
      const j = p * 3;
      if (oldL > 1e-4) {
        const ratio = newL / oldL;
        rgb[j] = clamp(data[i] * ratio, 0, 255);
        rgb[j + 1] = clamp(data[i + 1] * ratio, 0, 255);
        rgb[j + 2] = clamp(data[i + 2] * ratio, 0, 255);
      } else {
        const v = newL * 255;
        rgb[j] = v;
        rgb[j + 1] = v;
        rgb[j + 2] = v;
      }
    }

    // e) Skin map from centre half of face oval
    let fSumR = 0, fSumG = 0, fSumB = 0, fSumL = 0, fCount = 0;
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const p = y * aw + x;
        if (!subjectMask[p]) continue;
        const dx = (x - face.cx) / face.rx;
        const dy = (y - face.cy) / face.ry;
        if (dx * dx + dy * dy <= 0.25) {
          const j = p * 3;
          fSumR += rgb[j];
          fSumG += rgb[j + 1];
          fSumB += rgb[j + 2];
          fSumL += normL[p];
          fCount++;
        }
      }
    }

    const avgSkin = fCount > 0
      ? [fSumR / fCount, fSumG / fCount, fSumB / fCount]
      : [215, 175, 150];
    const faceAvgL = fCount > 0 ? fSumL / fCount : 0.6;
    const FACE_L = Math.max(0.3, faceAvgL);

    // Detect high-key pencil sketch / line drawing on bright paper
    let chromaSumAll = 0;
    const rawLList = [];
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      const maxC = Math.max(data[i], data[i + 1], data[i + 2]);
      const minC = Math.min(data[i], data[i + 1], data[i + 2]);
      chromaSumAll += maxC - minC;
      rawLList.push(rawL[p]);
    }
    const isHighKeySketch = (chromaSumAll / n) < 16 && percentile(rawLList, 0.70) > 0.78;

    const skinMask = new Uint8Array(n);
    const faceMask = new Uint8Array(n);
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const p = y * aw + x;
        if (!subjectMask[p]) continue;
        const dx = (x - face.cx) / face.rx;
        const dy = (y - face.cy) / face.ry;
        if (dx * dx + dy * dy <= 1) faceMask[p] = 1;

        if (isHighKeySketch) {
          // On a pencil sketch, only shaded tones (not blank white paper) count as skin fill
          if (faceMask[p] && normL[p] > 0.45 && normL[p] < 0.92) {
            skinMask[p] = 1;
          }
          continue;
        }

        const j = p * 3;
        const dr = rgb[j] - avgSkin[0];
        const dg = rgb[j + 1] - avgSkin[1];
        const db = rgb[j + 2] - avgSkin[2];
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        if (dist < 62 && normL[p] > 0.6 * faceAvgL) {
          skinMask[p] = 1;
        }
      }
    }

    // f) Bust shape: curve the bottom into rounded shoulders
    const bustMask = new Uint8Array(n);
    let skinArea = 0;
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const p = y * aw + x;
        if (!subjectMask[p]) continue;
        const bdx = (x - face.cx) / (aw * 0.5);
        const maxY = ah * 0.985 - ah * 0.06 * bdx * bdx;
        if (y < maxY) {
          bustMask[p] = 1;
          if (faceMask[p] || skinMask[p]) skinArea++;
        }
      }
    }

    // Integral image of normL for fast 17x17 local average
    const integralL = new Float64Array((aw + 1) * (ah + 1));
    for (let y = 0; y < ah; y++) {
      let rowSum = 0;
      for (let x = 0; x < aw; x++) {
        rowSum += normL[y * aw + x];
        integralL[(y + 1) * (aw + 1) + (x + 1)] = integralL[y * (aw + 1) + (x + 1)] + rowSum;
      }
    }

    // 3x3 blurred brightness for hair/clothes gradient lines
    const blurL = new Float32Array(n);
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        let sum = 0, cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= ah) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= aw) continue;
            sum += normL[yy * aw + xx];
            cnt++;
          }
        }
        blurL[y * aw + x] = sum / cnt;
      }
    }

    return {
      aw, ah, rgb, normL, blurL, integralL,
      subjectMask, bustMask, faceMask, skinMask,
      skinArea, face, FACE_L, avgSkin,
      usedFallbackOval, isHighKeySketch,
    };
  }

  // ---------------------------------------------------------------------------
  // Drone Font Polylines (Section 4)
  // ---------------------------------------------------------------------------
  const O_ = [[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]];
  const P_ = [[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]];
  const GLYPHS = {
    A: [[[0, 6], [2, 0], [4, 6]], [[0.7, 4], [3.3, 4]]],
    B: [P_, [[3, 3], [4, 4], [4, 5], [3, 6], [0, 6]]],
    C: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5]]],
    D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
    E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
    F: [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3, 3]]],
    G: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 3.5], [2.5, 3.5]]],
    H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
    I: [[[1, 0], [3, 0]], [[2, 0], [2, 6]], [[1, 6], [3, 6]]],
    J: [[[4, 0], [4, 5], [3, 6], [1, 6], [0, 5]]],
    K: [[[0, 0], [0, 6]], [[4, 0], [0, 3.5]], [[1.3, 2.6], [4, 6]]],
    L: [[[0, 0], [0, 6], [4, 6]]],
    M: [[[0, 6], [0, 0], [2, 3], [4, 0], [4, 6]]],
    N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
    O: [O_],
    P: [P_],
    Q: [O_, [[2.5, 4.5], [4, 6]]],
    R: [P_, [[2, 3], [4, 6]]],
    S: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 2], [1, 3], [3, 3], [4, 4], [4, 5], [3, 6], [1, 6], [0, 5]]],
    T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
    U: [[[0, 0], [0, 5], [1, 6], [3, 6], [4, 5], [4, 0]]],
    V: [[[0, 0], [2, 6], [4, 0]]],
    W: [[[0, 0], [1, 6], [2, 3], [3, 6], [4, 0]]],
    X: [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
    Y: [[[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]],
    Z: [[[0, 0], [4, 0], [0, 6], [4, 6]]],
    "0": [O_],
    "1": [[[1, 1], [2, 0], [2, 6]], [[1, 6], [3, 6]]],
    "2": [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [0, 6], [4, 6]]],
    "3": [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3], [1.5, 3]], [[3, 3], [4, 4], [4, 5], [3, 6], [1, 6], [0, 5]]],
    "4": [[[3, 6], [3, 0], [0, 4], [4, 4]]],
    "5": [[[4, 0], [0, 0], [0, 3], [3, 3], [4, 4], [4, 5], [3, 6], [0, 6]]],
    "6": [[[4, 0.5], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]]],
    "7": [[[0, 0], [4, 0], [1.5, 6]]],
    "8": [[[1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3], [1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3]]],
    "9": [[[4, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6]]],
    "-": [[[1, 3], [3, 3]]],
    "!": [[[2, 0], [2, 4.2]], [[2, 6], [2, 6]]],
    ".": [[[2, 6], [2, 6]]],
    "♥": [[[2, 6], [0, 3], [0, 1], [1, 0], [2, 1], [3, 0], [4, 1], [4, 3], [2, 6]]],
  };

  function buildNameDrones(name, topY, textH) {
    const clean = name.trim().toUpperCase().slice(0, 24);
    if (!clean || textH <= 0) return [];

    const chars = Array.from(clean);
    const totalUnitsW = chars.length * 4 + Math.max(0, chars.length - 1) * 1.6;
    let unit = textH / 6;
    if (totalUnitsW * unit > W * 0.82) {
      unit = (W * 0.82) / totalUnitsW;
    }

    const totalPxW = totalUnitsW * unit;
    const startX = (W - totalPxW) * 0.5;
    const step = 0.78 * unit;
    const minDistSq = (0.7 * step) * (0.7 * step);
    const pts = [];

    const addIfFar = (x, y) => {
      for (let i = pts.length - 1; i >= 0; i--) {
        const dx = pts[i].x - x;
        const dy = pts[i].y - y;
        if (dx * dx + dy * dy < minDistSq) return;
      }
      pts.push({ x, y });
    };

    for (let cIdx = 0; cIdx < chars.length; cIdx++) {
      const ch = chars[cIdx];
      const strokes = GLYPHS[ch];
      if (!strokes) continue;
      const ox = startX + cIdx * 5.6 * unit;

      for (let s = 0; s < strokes.length; s++) {
        const poly = strokes[s];
        if (poly.length === 2 && poly[0][0] === poly[1][0] && poly[0][1] === poly[1][1]) {
          addIfFar(ox + poly[0][0] * unit, topY + poly[0][1] * unit);
          continue;
        }
        for (let k = 0; k < poly.length - 1; k++) {
          const x0 = ox + poly[k][0] * unit;
          const y0 = topY + poly[k][1] * unit;
          const x1 = ox + poly[k + 1][0] * unit;
          const y1 = topY + poly[k + 1][1] * unit;
          const segLen = Math.hypot(x1 - x0, y1 - y0);
          const nSteps = Math.max(1, Math.round(segLen / step));
          for (let i = 0; i <= nSteps; i++) {
            const t = i / nSteps;
            addIfFar(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
          }
        }
      }
    }

    return pts.map((p) => ({
      tx: p.x,
      ty: p.y,
      r: 255,
      g: 196,
      b: 140,
      alpha: 1,
      isPortrait: false,
      isHair: false,
      isEye: false,
      isHiddenEye: false,
      radius: Math.max(1.4, unit * 0.34),
      photoY: 0,
      swayWeight: 0,
      swaySide: 0,
    }));
  }

  // ---------------------------------------------------------------------------
  // Drone Placement & Show Choreography (Sections 3, 4, 5)
  // ---------------------------------------------------------------------------
  function tintDroneColor(r, g, b, L, isHairOrClothes) {
    let cr = r * 1.35 + 30;
    let cg = g * 1.35 + 20;
    let cb = b * 1.35 + 25;
    const mean = (cr + cg + cb) / 3;
    cr = Math.max(0, mean + (cr - mean) * 1.45);
    cg = Math.max(0, mean + (cg - mean) * 1.45);
    cb = Math.max(0, mean + (cb - mean) * 1.45);
    const maxC = Math.max(1, cr, cg, cb);
    cr = (cr / maxC) * 255;
    cg = (cg / maxC) * 255;
    cb = (cb / maxC) * 255;

    if (isHairOrClothes) {
      cr = cr * 0.62 + 255 * 0.3;
      cg = cg * 0.62 + 255 * 0.3;
      cb = cb * 0.62 + 255 * 0.3;
    } else {
      const v = Math.min(1, 0.5 + 0.7 * Math.pow(L, 0.9));
      cr *= v;
      cg *= v;
      cb *= v;
    }
    return [Math.round(clamp(cr, 0, 255)), Math.round(clamp(cg, 0, 255)), Math.round(clamp(cb, 0, 255))];
  }

  function buildShow() {
    if (!loadedImage) {
      drones = [];
      faceMeta = null;
      return;
    }

    const analysis = analyzePhoto(loadedImage);
    const {
      aw, ah, rgb, normL, blurL, integralL,
      bustMask, faceMask, skinMask,
      skinArea, face, FACE_L, avgSkin,
      usedFallbackOval, isHighKeySketch,
    } = analysis;

    // Layout (Section 3)
    const hasName = currentName.trim().length > 0;
    const textH = hasName ? Math.min(H * 0.06, W * 0.1) : 0;
    const gap = hasName ? H * 0.02 : 0;
    const room = horizon - H * (W > H ? 0.14 : 0.11);
    const scale = Math.min((W * 0.9) / aw, (room - textH - gap) / ah);
    const portraitW = aw * scale;
    const portraitH = ah * scale;
    const spare = room - portraitH - gap - textH;
    const top = Math.max(0.025 * H, W > H ? spare - H * 0.04 : spare * 0.45);
    const left = (W - portraitW) * 0.5;

    // Drone spacing & patch radius (Section 4)
    let sp = Math.max(
      5,
      Math.sqrt((skinArea * scale * scale) / (2400 * 0.62 * clamp(portraitW / 900, 0.6, 1)))
    );
    if (isHighKeySketch) {
      sp = clamp(Math.min(sp, portraitW / 105), 3.6, 5.2);
    }
    const rad = Math.max(1, Math.round((sp / scale) * 0.4));
    const dotRadius = isHighKeySketch ? Math.max(1.15, sp * 0.22) : Math.max(1.4, sp * 0.2);

    // Spatial hash for fast minimum-distance checks
    const cellSize = sp;
    const grid = new Map();
    const placed = [];

    const hashKey = (gx, gy) => `${gx},${gy}`;
    const isClear = (sx, sy, minDist) => {
      const gx = Math.floor(sx / cellSize);
      const gy = Math.floor(sy / cellSize);
      const minD2 = minDist * minDist;
      const range = Math.ceil(minDist / cellSize);
      for (let dy = -range; dy <= range; dy++) {
        for (let dx = -range; dx <= range; dx++) {
          const bucket = grid.get(hashKey(gx + dx, gy + dy));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const p = bucket[i];
            const ddx = p.tx - sx;
            const ddy = p.ty - sy;
            if (ddx * ddx + ddy * ddy < minD2) return false;
          }
        }
      }
      return true;
    };

    const addPlaced = (drone) => {
      const gx = Math.floor(drone.tx / cellSize);
      const gy = Math.floor(drone.ty / cellSize);
      const key = hashKey(gx, gy);
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(drone);
      placed.push(drone);
    };

    // Helper: sample patch statistics around photo (px, py)
    const samplePatch = (px, py) => {
      const cx = clamp(Math.round(px), 0, aw - 1);
      const cy = clamp(Math.round(py), 0, ah - 1);
      let sumR = 0, sumG = 0, sumB = 0, sumL = 0;
      let total = 0, skinCnt = 0, darkCnt = 0, whiteCnt = 0;

      for (let dy = -rad; dy <= rad; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= ah) continue;
        for (let dx = -rad; dx <= rad; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= aw) continue;
          const p = yy * aw + xx;
          if (!bustMask[p]) continue;
          const j = p * 3;
          const r = rgb[j], g = rgb[j + 1], b = rgb[j + 2];
          const l = normL[p];
          sumR += r;
          sumG += g;
          sumB += b;
          sumL += l;
          total++;
          if (skinMask[p]) skinCnt++;
          if (l < FACE_L * 0.38) darkCnt++;
          const { sat } = rgbToHueSat(r, g, b);
          if (l > FACE_L * 0.72 && sat < 0.25) whiteCnt++;
        }
      }

      if (total === 0) return null;
      const avgR = sumR / total;
      const avgG = sumG / total;
      const avgB = sumB / total;
      const avgL = sumL / total;

      // 17x17 local average using integral image
      const x0 = Math.max(0, cx - 8);
      const y0 = Math.max(0, cy - 8);
      const x1 = Math.min(aw - 1, cx + 8);
      const y1 = Math.min(ah - 1, cy + 8);
      const w17 = x1 - x0 + 1;
      const h17 = y1 - y0 + 1;
      const sum17 =
        integralL[(y1 + 1) * (aw + 1) + (x1 + 1)] -
        integralL[y0 * (aw + 1) + (x1 + 1)] -
        integralL[(y1 + 1) * (aw + 1) + x0] +
        integralL[y0 * (aw + 1) + x0];
      const localAvg17 = sum17 / (w17 * h17);

      return {
        avgR, avgG, avgB, avgL,
        skinFrac: skinCnt / total,
        darkFrac: darkCnt / total,
        hasEyeMix: darkCnt > 0 && whiteCnt > 0,
        localAvg17,
      };
    };

    const isEyeRegion = (px, py) => {
      const relY = (py - face.y) / face.h;
      return relY >= 0.12 && relY <= 0.50;
    };

    const makePortraitDrone = (px, py, patch, isHairOrClothes, isHiddenEye) => {
      const sx = left + px * scale;
      const sy = top + py * scale;
      const [cr, cg, cb] = isHiddenEye
        ? tintDroneColor(avgSkin[0], avgSkin[1], avgSkin[2], FACE_L, false)
        : tintDroneColor(patch.avgR, patch.avgG, patch.avgB, patch.avgL, isHairOrClothes);

      let fade = 0.12 + 0.88 * smoothstep((ah * 0.985 - py) / (ah * 0.2));

      // If we used the soft bust-oval fallback, fade smoothly near the oval edge instead of a hard border
      if (usedFallbackOval) {
        const hdx = (px - face.cx) / (face.rx * 1.35);
        const hdy = (py - face.cy) / (face.ry * 1.3);
        const sdx = (px - face.cx) / (face.w * 1.9);
        const sdy = (py - (face.cy + face.h * 1.25)) / (face.h * 1.4);
        const ovalR = Math.min(Math.hypot(hdx, hdy), Math.hypot(sdx, sdy));
        fade *= 1 - smoothstep((ovalR - 0.72) / 0.28);
      }

      // Hair sway weight & side
      const fdx = (px - face.cx) / face.rx;
      const fdy = (py - face.cy) / face.ry;
      const ovalDist = Math.sqrt(fdx * fdx + fdy * fdy);
      const isHair = !faceMask[Math.round(py) * aw + Math.round(px)] && patch.avgL < 0.52;
      const swayWeight = isHair
        ? clamp((py - Math.max(0, face.y - face.h * 0.25)) / (ah * 0.7), 0, 1) *
          smoothstep((ovalDist - 0.95) / 0.45)
        : 0;

      return {
        tx: sx,
        ty: sy,
        r: cr,
        g: cg,
        b: cb,
        alpha: fade,
        isPortrait: true,
        isHair,
        isEye: !isHiddenEye && faceMask[Math.round(py) * aw + Math.round(px)] && isEyeRegion(px, py) && patch.hasEyeMix,
        isHiddenEye,
        radius: dotRadius,
        photoY: py,
        swayWeight,
        swaySide: px < face.cx ? -1 : 1,
      };
    };

    // 1) Silhouette: real edge of subject against background (skip if using fallback oval)
    const edgePoints = [];
    if (!usedFallbackOval) {
      for (let y = 1; y < ah - 1; y++) {
        for (let x = 1; x < aw - 1; x++) {
          const p = y * aw + x;
          if (!bustMask[p]) continue;
          // Check if on subject-background boundary (ignore bottom curve cutoff)
          const bdx = (x - face.cx) / (aw * 0.5);
          const maxY = ah * 0.985 - ah * 0.06 * bdx * bdx;
          if (y >= maxY - 2) continue;

          const isBoundary =
            !bustMask[p - 1] || !bustMask[p + 1] || !bustMask[p - aw] || !bustMask[p + aw];
          if (isBoundary) edgePoints.push({ x, y });
        }
      }
    }

    for (let i = 0; i < edgePoints.length; i++) {
      const { x, y } = edgePoints[i];
      const sx = left + x * scale;
      const sy = top + y * scale;
      if (!isClear(sx, sy, 0.92 * sp)) continue;

      // Sample 2.2 * rad inside the edge toward the face/subject centre
      const vx = face.cx - x;
      const vy = face.cy - y;
      const vLen = Math.hypot(vx, vy) || 1;
      const inX = clamp(x + (vx / vLen) * 2.2 * rad, 0, aw - 1);
      const inY = clamp(y + (vy / vLen) * 2.2 * rad, 0, ah - 1);
      const patch = samplePatch(inX, inY);
      if (!patch) continue;

      const p = y * aw + x;
      const isSkinOrFace = faceMask[p] || patch.skinFrac > 0.5;
      addPlaced(makePortraitDrone(x, y, patch, !isSkinOrFace, false));
    }

    // 2) Skin FILL: hex grid (row step sp*0.866, odd rows shifted sp/2), min dist 0.62*sp
    if (!isHighKeySketch) {
      const rowStep = sp * 0.866;
      const minHexDist = 0.62 * sp;
      let rowIdx = 0;
      for (let sy = top; sy < top + portraitH; sy += rowStep, rowIdx++) {
        const shift = (rowIdx % 2) * (sp * 0.5);
        for (let sx = left + shift; sx < left + portraitW; sx += sp) {
          const px = Math.round((sx - left) / scale);
          const py = Math.round((sy - top) / scale);
          if (px < 0 || px >= aw || py < 0 || py >= ah) continue;
          const p = py * aw + px;
          if (!bustMask[p]) continue;

          const patch = samplePatch(px, py);
          if (!patch) continue;

          const inFace = faceMask[p] === 1;
          if (!inFace && patch.skinFrac <= 0.5) continue;

          // Face clarity: gap detection on the face
          if (inFace) {
            const { hue, sat } = rgbToHueSat(patch.avgR, patch.avgG, patch.avgB);
            const isLips = (hue < 15 || hue > 335) && sat > 0.3;
            const isGap =
              patch.darkFrac > 0.30 ||
              (patch.avgL < patch.localAvg17 * 0.80 && !isLips) ||
              patch.avgL < FACE_L * 0.6;

            if (isGap) {
              // Hidden eyelid drone for dark eye spots
              if (isEyeRegion(px, py) && patch.hasEyeMix && isClear(sx, sy, minHexDist)) {
                addPlaced(makePortraitDrone(px, py, patch, false, true));
              }
              continue;
            }
          }

          if (!isClear(sx, sy, minHexDist)) continue;
          addPlaced(makePortraitDrone(px, py, patch, false, false));
        }
      }
    }

    // 3) Hair, clothes, and pencil-sketch strokes as LINES
    const gradList = [];
    for (let y = 1; y < ah - 1; y++) {
      for (let x = 1; x < aw - 1; x++) {
        const p = y * aw + x;
        if (!bustMask[p]) continue;
        if (!isHighKeySketch && (faceMask[p] || skinMask[p])) continue;
        const gx =
          -blurL[(y - 1) * aw + (x - 1)] + blurL[(y - 1) * aw + (x + 1)] -
          2 * blurL[y * aw + (x - 1)] + 2 * blurL[y * aw + (x + 1)] -
          blurL[(y + 1) * aw + (x - 1)] + blurL[(y + 1) * aw + (x + 1)];
        const gy =
          -blurL[(y - 1) * aw + (x - 1)] - 2 * blurL[(y - 1) * aw + x] - blurL[(y - 1) * aw + (x + 1)] +
          blurL[(y + 1) * aw + (x - 1)] + 2 * blurL[(y + 1) * aw + x] + blurL[(y + 1) * aw + (x + 1)];
        const mag = Math.hypot(gx, gy);
        if (isHighKeySketch) {
          const ink = Math.max(0, 0.86 - normL[p]);
          const score = ink * 1.15 + mag * 0.75;
          if (score > 0.14) gradList.push({ x, y, mag: score, ink });
        } else {
          gradList.push({ x, y, mag, ink: 0 });
        }
      }
    }

    if (gradList.length > 0) {
      gradList.sort((a, b) => b.mag - a.mag);
      const keepCount = isHighKeySketch ? gradList.length : Math.floor(gradList.length * 0.38);
      const lineSpacing = isHighKeySketch ? 0.76 * sp : 0.98 * sp;
      for (let i = 0; i < keepCount; i++) {
        const { x, y, ink } = gradList[i];
        const sx = left + x * scale;
        const sy = top + y * scale;
        if (!isClear(sx, sy, lineSpacing)) continue;
        const patch = samplePatch(x, y);
        if (!patch) continue;
        const drone = makePortraitDrone(x, y, patch, true, false);
        if (isHighKeySketch) {
          const bright = clamp(0.45 + ink * 1.1, 0.45, 1);
          drone.r = Math.round(255 * bright);
          drone.g = Math.round(225 * bright);
          drone.b = Math.round(190 * bright);
        }
        addPlaced(drone);
      }
    }

    // Name drones underneath
    const nameTop = top + portraitH + gap;
    const nameDrones = hasName ? buildNameDrones(currentName, nameTop, textH) : [];
    const allDrones = placed.concat(nameDrones);
    const N = allDrones.length;

    // Assign launch spots (sorted left to right by target x, 10 rows behind skyline)
    const sortedByX = allDrones.map((d, idx) => ({ idx, tx: d.tx })).sort((a, b) => a.tx - b.tx);
    const cols = Math.max(1, Math.ceil(N / 10));
    for (let rank = 0; rank < N; rank++) {
      const d = allDrones[sortedByX[rank].idx];
      const row = rank % 10;
      const col = Math.floor(rank / 10);
      d.lx = 0.06 * W + (cols > 1 ? (col / (cols - 1)) : 0.5) * 0.88 * W;
      d.ly = 0.975 * H + row * 0.0016 * H;
      d.stagger = Math.random() * 0.22;
    }

    // Assign Fibonacci sphere points paired by y-bands then x
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const spherePts = [];
    for (let i = 0; i < N; i++) {
      const y = N > 1 ? 1 - (i / (N - 1)) * 2 : 0; // +1 (top) to -1 (bottom)
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;
      spherePts.push({
        sx: Math.cos(theta) * r,
        sy: -y, // screen y down
        sz: Math.sin(theta) * r,
      });
    }

    const numBands = Math.max(1, Math.round(Math.sqrt(N) / 1.4));
    const dronesByY = allDrones.map((d, idx) => ({ idx, x: d.tx, y: d.ty })).sort((a, b) => a.y - b.y);
    spherePts.sort((a, b) => a.sy - b.sy);

    for (let b = 0; b < numBands; b++) {
      const start = Math.floor((b * N) / numBands);
      const end = Math.floor(((b + 1) * N) / numBands);
      const droneSlice = dronesByY.slice(start, end).sort((a, b2) => a.x - b2.x);
      const sphereSlice = spherePts.slice(start, end).sort((a, b2) => a.sx - b2.sx);
      for (let i = 0; i < droneSlice.length; i++) {
        const d = allDrones[droneSlice[i].idx];
        const spPt = sphereSlice[i];
        d.gx = spPt.sx;
        d.gy = spPt.sy;
        d.gz = spPt.sz;
      }
    }

    const blockH = portraitH + gap + textH;
    const globeCx = W * 0.5;
    const globeCy = top + blockH * 0.47;
    const globeR = 0.4 * Math.min(W, blockH);

    const [skinR, skinG, skinB] = tintDroneColor(avgSkin[0], avgSkin[1], avgSkin[2], FACE_L, false);

    faceMeta = {
      portraitLeft: left,
      portraitTop: top,
      portraitW,
      portraitH,
      faceBottomCx: left + face.cx * scale,
      faceBottomCy: top + (face.y + face.h) * scale,
      globeCx,
      globeCy,
      globeR,
      skinColor: [skinR, skinG, skinB],
    };

    drones = allDrones;
  }

  // ---------------------------------------------------------------------------
  // Web Audio Firecracker Sound (Section 7)
  // ---------------------------------------------------------------------------
  let audioCtx = null;
  let masterGain = null;
  let noiseBuffer = null;
  let soundOn = false;
  let wantSoundOn = localStorage.getItem("droneShowSound") === "1";

  function updateSoundIcons() {
    if (soundOn) {
      iconSoundOn.classList.remove("hidden");
      iconSoundOff.classList.add("hidden");
    } else {
      iconSoundOn.classList.add("hidden");
      iconSoundOff.classList.remove("hidden");
    }
  }

  function ensureAudio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      audioCtx = new AC();

      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 6;

      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.7;

      masterGain.connect(comp);
      comp.connect(audioCtx.destination);

      // 2 s white-noise buffer
      const len = audioCtx.sampleRate * 2;
      noiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
      const ch = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
    return true;
  }

  function makePanner(xPos) {
    const p = audioCtx.createStereoPanner();
    p.pan.value = clamp((xPos / Math.max(1, W)) * 2 - 1, -0.9, 0.9);
    p.connect(masterGain);
    return p;
  }

  function playLaunchSound(xPos, flightDur) {
    if (!soundOn || !audioCtx) return;
    const now = audioCtx.currentTime;
    const pan = makePanner(xPos);

    // 55% get a sine whistle
    if (Math.random() < 0.55) {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = "sine";
      const f0 = 700 + Math.random() * 300;
      const f1 = 1800 + Math.random() * 900;
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(f1, now + flightDur);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.035, now + 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, now + flightDur);
      osc.connect(g);
      g.connect(pan);
      osc.start(now);
      osc.stop(now + flightDur + 0.02);
    }

    // Band-pass noise hiss 2.5 -> 5 kHz
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = audioCtx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(2500, now);
    bp.frequency.exponentialRampToValueAtTime(5000, now + flightDur);
    bp.Q.value = 2;
    const hg = audioCtx.createGain();
    hg.gain.setValueAtTime(0.05, now);
    hg.gain.exponentialRampToValueAtTime(0.001, now + flightDur);
    src.connect(bp);
    bp.connect(hg);
    hg.connect(pan);
    src.start(now);
    src.stop(now + flightDur + 0.02);
  }

  function playBurstSound(xPos, yPos, isWillow) {
    if (!soundOn || !audioCtx) return;
    const distFactor = clamp(1 - yPos / Math.max(1, horizon), 0, 1);
    const delay = 0.04 + distFactor * 0.18;
    const vol = 1 - distFactor * 0.45;
    const t0 = audioCtx.currentTime + delay;
    const pan = makePanner(xPos);

    // Sine thump 95 -> 38 Hz over 0.45 s
    const osc = audioCtx.createOscillator();
    const og = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(95, t0);
    osc.frequency.exponentialRampToValueAtTime(38, t0 + 0.45);
    og.gain.setValueAtTime(0.45 * vol, t0);
    og.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
    osc.connect(og);
    og.connect(pan);
    osc.start(t0);
    osc.stop(t0 + 0.48);

    // Low-pass noise rumble 1200 -> 160 Hz over 1.2-2 s
    const rDur = 1.2 + Math.random() * 0.8;
    const rSrc = audioCtx.createBufferSource();
    rSrc.buffer = noiseBuffer;
    const lp = audioCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(1200, t0);
    lp.frequency.exponentialRampToValueAtTime(160, t0 + rDur);
    const rg = audioCtx.createGain();
    rg.gain.setValueAtTime(0.35 * vol, t0);
    rg.gain.exponentialRampToValueAtTime(0.001, t0 + rDur);
    rSrc.connect(lp);
    lp.connect(rg);
    rg.connect(pan);
    rSrc.start(t0);
    rSrc.stop(t0 + rDur + 0.05);

    // 0.12 s high-pass noise crack
    const cSrc = audioCtx.createBufferSource();
    cSrc.buffer = noiseBuffer;
    const hp = audioCtx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1800;
    const cg = audioCtx.createGain();
    cg.gain.setValueAtTime(0.4 * vol, t0);
    cg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
    cSrc.connect(hp);
    hp.connect(cg);
    cg.connect(pan);
    cSrc.start(t0);
    cSrc.stop(t0 + 0.14);

    // Crackle pops
    if (isWillow || Math.random() < 0.35) {
      const popCount = 26 + Math.floor(Math.random() * 31);
      const startOff = isWillow ? 1.4 : 0.8;
      for (let i = 0; i < popCount; i++) {
        const pt = t0 + startOff + Math.random() * 1.1;
        const pDur = 0.012 + Math.random() * 0.02;
        const pSrc = audioCtx.createBufferSource();
        pSrc.buffer = noiseBuffer;
        const php = audioCtx.createBiquadFilter();
        php.type = "highpass";
        php.frequency.value = 2600 + Math.random() * 1400;
        const pg = audioCtx.createGain();
        pg.gain.setValueAtTime(0.14 * vol, pt);
        pg.gain.exponentialRampToValueAtTime(0.001, pt + pDur);
        pSrc.connect(php);
        php.connect(pg);
        pg.connect(pan);
        pSrc.start(pt, Math.random() * 1.5, pDur + 0.01);
      }
    }
  }

  function setSoundEnabled(next) {
    if (next) {
      if (!ensureAudio()) return;
      soundOn = true;
      wantSoundOn = true;
      localStorage.setItem("droneShowSound", "1");
    } else {
      soundOn = false;
      wantSoundOn = false;
      localStorage.setItem("droneShowSound", "0");
    }
    updateSoundIcons();
  }

  // ---------------------------------------------------------------------------
  // Fireworks System (Section 6)
  // ---------------------------------------------------------------------------
  const HUE_PALETTES = [
    [0, 30], [45, 55], [120, 160], [190, 210], [280, 320], [330, 350],
  ];

  let rockets = [];
  let sparks = [];
  let flashes = [];
  let nextLaunchTimer = 0.6;

  function isInsidePortraitBox(x, y) {
    if (!faceMeta) return false;
    const pad = Math.min(W, H) * 0.1;
    return (
      x >= faceMeta.portraitLeft - pad &&
      x <= faceMeta.portraitLeft + faceMeta.portraitW + pad &&
      y >= faceMeta.portraitTop - pad &&
      y <= faceMeta.portraitTop + faceMeta.portraitH + pad
    );
  }

  function pickBurstTarget() {
    let tx = W * (0.04 + Math.random() * 0.92);
    let ty = horizon * (0.08 + Math.random() * 0.72);
    for (let attempt = 0; attempt < 30; attempt++) {
      if (!isInsidePortraitBox(tx, ty)) break;
      tx = W * (0.04 + Math.random() * 0.92);
      ty = horizon * (0.08 + Math.random() * 0.72);
    }
    return { tx, ty };
  }

  function createBurstAt(bx, by, silent = false) {
    const count = 110 + Math.floor(Math.random() * 81);
    const minDim = Math.min(W, H);
    const baseSpeed = minDim * (0.2 + Math.random() * 0.12);
    const isRing = Math.random() < 0.30;
    const isWillow = Math.random() < 0.18;

    const pal = HUE_PALETTES[Math.floor(Math.random() * HUE_PALETTES.length)];
    const hue = pal[0] + Math.random() * (pal[1] - pal[0]);

    for (let i = 0; i < count; i++) {
      const angle = isRing ? (i / count) * Math.PI * 2 : Math.random() * Math.PI * 2;
      const spd = isRing ? baseSpeed : baseSpeed * (0.35 + Math.random() * 0.65);
      const maxLife = isWillow ? 2.6 + Math.random() * 1.0 : 1.3 + Math.random() * 0.9;
      sparks.push({
        x: bx,
        y: by,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        life: 0,
        maxLife,
        drag: isWillow ? 1.6 : 1.1,
        color: isWillow ? "rgb(255, 200, 120)" : `hsl(${Math.round(hue)}, 100%, 64%)`,
      });
    }

    flashes.push({
      x: bx,
      y: by,
      radius: 0.32 * minDim,
      life: 0,
      maxLife: 0.6,
      color: isWillow ? "255, 200, 120" : "255, 230, 200",
    });

    if (!silent) {
      playBurstSound(bx, by, isWillow);
    }
  }

  function launchRocket() {
    const { tx, ty } = pickBurstTarget();
    const sx = tx + (Math.random() - 0.5) * W * 0.08;
    const sy = horizon + 4;
    const dur = 0.9 + Math.random() * 0.6;
    rockets.push({
      sx, sy, tx, ty,
      x: sx, y: sy,
      px: sx, py: sy,
      elapsed: 0,
      dur,
    });
    playLaunchSound(sx, dur);
  }

  function updateFireworks(dt) {
    nextLaunchTimer -= dt;
    if (nextLaunchTimer <= 0) {
      launchRocket();
      const inFinale = showTime >= 6 && showTime <= 20;
      if (inFinale && Math.random() < 0.32) {
        launchRocket();
      }
      nextLaunchTimer = inFinale ? 0.3 + Math.random() * 0.5 : 0.9 + Math.random() * 1.3;
    }

    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.elapsed += dt;
      const p = clamp(r.elapsed / r.dur, 0, 1);
      const easeOut = 1 - (1 - p) * (1 - p);
      r.px = r.x;
      r.py = r.y;
      r.x = r.sx + (r.tx - r.sx) * easeOut;
      r.y = r.sy + (r.ty - r.sy) * easeOut;
      if (p >= 1) {
        createBurstAt(r.tx, r.ty, false);
        rockets.splice(i, 1);
      }
    }

    const grav = H * 0.09;
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        sparks.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-s.drag * dt);
      s.vx *= damp;
      s.vy = s.vy * damp + grav * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    for (let i = flashes.length - 1; i >= 0; i--) {
      flashes[i].life += dt;
      if (flashes[i].life >= flashes[i].maxLife) {
        flashes.splice(i, 1);
      }
    }
  }

  function drawFireworks() {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Soft radial flashes
    for (let i = 0; i < flashes.length; i++) {
      const f = flashes[i];
      const a = 0.22 * (1 - f.life / f.maxLife);
      const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius);
      grad.addColorStop(0, `rgba(${f.color}, ${a.toFixed(3)})`);
      grad.addColorStop(1, `rgba(${f.color}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rising rockets
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(255, 220, 180, 0.8)";
    for (let i = 0; i < rockets.length; i++) {
      const r = rockets[i];
      ctx.beginPath();
      ctx.moveTo(r.px, r.py);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();
    }

    // Sparks
    ctx.lineWidth = 1.8;
    for (let i = 0; i < sparks.length; i++) {
      const s = sparks[i];
      const ratio = s.life / s.maxLife;
      let alpha = Math.pow(Math.max(0, 1 - ratio), 1.5);
      if (ratio > 0.6) {
        alpha *= 0.6 + 0.4 * Math.sin(40 * s.life);
      }
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = s.color;
      ctx.beginPath();
      ctx.moveTo(s.x - s.vx * 0.07, s.y - s.vy * 0.07);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Frame Rendering (Sections 1, 4, 5)
  // ---------------------------------------------------------------------------
  function getBlinkAmount(t) {
    const modT = ((t % 15.5) + 15.5) % 15.5;
    const blinkStarts = [1.2, 5.1, 5.45, 9.6, 13.4];
    for (let i = 0; i < blinkStarts.length; i++) {
      const dt = modT - blinkStarts[i];
      if (dt >= 0 && dt <= 0.26) {
        return Math.pow(Math.sin(Math.PI * (dt / 0.26)), 0.7);
      }
    }
    return 0;
  }

  function renderFrame(t, forceEyesOpen = false) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Sky
    const sky = ctx.createLinearGradient(0, 0, 0, horizon);
    sky.addColorStop(0, "#010207");
    sky.addColorStop(1, "#0a0b1a");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // 2. Fireworks behind drones
    drawFireworks();

    // 3. Drones
    if (drones.length > 0 && faceMeta) {
      const rot = 2 * Math.PI * (smootherstep((t - 1.5) / 6.5) + smootherstep((t - 19.6) / 6.5));
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);

      const blink = forceEyesOpen ? 0 : getBlinkAmount(t);
      const breathScale = 1 + 0.007 * Math.sin((2 * Math.PI * t) / 4.8);
      const breathLift = -0.003 * faceMeta.portraitH * (0.5 + 0.5 * Math.sin((2 * Math.PI * t) / 4.8));

      // Smoothly blend alive motion during portrait hold (8.3 - 19.3)
      const aliveWeight =
        t < 8.3
          ? smootherstep((t - 7.3) / 1.0)
          : t > 19.3
          ? 1 - smootherstep((t - 19.3) / 1.0)
          : 1;

      const [skinR, skinG, skinB] = faceMeta.skinColor;

      for (let i = 0; i < drones.length; i++) {
        const d = drones[i];

        // Globe projected coordinates
        const rx = d.gx * cosR + d.gz * sinR;
        const rz = -d.gx * sinR + d.gz * cosR;
        const persp = 1 / (1.6 - rz * 0.5);
        const globeX = faceMeta.globeCx + rx * faceMeta.globeR * 1.25 * persp;
        const globeY = faceMeta.globeCy + d.gy * faceMeta.globeR * 1.25 * persp;
        const globeBright = 0.35 + 0.65 * ((rz + 1) * 0.5);

        // Alive portrait target
        let px = d.tx;
        let py = d.ty;
        if (d.isPortrait && aliveWeight > 0) {
          const bx = faceMeta.faceBottomCx + (px - faceMeta.faceBottomCx) * breathScale;
          const by = faceMeta.faceBottomCy + (py - faceMeta.faceBottomCy) * breathScale + breathLift;
          px = px + (bx - px) * aliveWeight;
          py = py + (by - py) * aliveWeight;

          if (d.swayWeight > 0) {
            const w = d.swayWeight * aliveWeight;
            const sdx =
              w * (3.4 * Math.sin(1.1 * t - d.photoY * 0.011) + Math.sin(2.3 * t + d.photoY * 0.03)) +
              w * d.swaySide * 1.1 * Math.sin(0.55 * t - d.photoY * 0.0055);
            const sdy = w * 0.6 * Math.sin(1.1 * t - d.photoY * 0.011 + 1.3);
            px += sdx;
            py += sdy;
          }
        }

        // Continuous timeline interpolation
        let x, y, alpha;
        if (t < 1.2) {
          x = d.lx;
          y = d.ly;
          alpha = 0.5 * smootherstep(clamp((t - d.stagger * 2.5) / 0.5, 0, 1));
        } else if (t < 4.0) {
          const q = smootherstep(clamp(((t - 1.2) / 2.8 - d.stagger) / (1 - d.stagger), 0, 1));
          x = d.lx + (globeX - d.lx) * q;
          y = d.ly + (globeY - d.ly) * q;
          const baseA = 0.5 + (globeBright - 0.5) * q;
          alpha = baseA;
        } else if (t < 4.8) {
          x = globeX;
          y = globeY;
          alpha = globeBright;
        } else if (t < 8.3) {
          const q = smootherstep(clamp(((t - 4.8) / 3.5 - d.stagger) / (1 - d.stagger), 0, 1));
          x = globeX + (px - globeX) * q;
          y = globeY + (py - globeY) * q;
          alpha = globeBright + (d.alpha - globeBright) * q;
        } else if (t < 19.3) {
          x = px;
          y = py;
          alpha = d.alpha;
        } else if (t < 22.8) {
          const q = smootherstep(clamp(((t - 19.3) / 3.5 - d.stagger) / (1 - d.stagger), 0, 1));
          x = px + (globeX - px) * q;
          y = py + (globeY - py) * q;
          alpha = d.alpha + (globeBright - d.alpha) * q;
        } else if (t < 26.2) {
          const q = smootherstep(clamp(((t - 22.8) / 3.4 - d.stagger) / (1 - d.stagger), 0, 1));
          x = globeX + (d.lx - globeX) * q;
          y = globeY + (d.ly - globeY) * q;
          alpha = globeBright + (0.5 - globeBright) * q;
          if (t > 26.0) {
            alpha *= 1 - smootherstep((t - 26.0) / 1.0);
          }
        } else {
          x = d.lx;
          y = d.ly;
          alpha = 0.5 * (1 - smootherstep((t - 26.0) / 1.0));
        }

        // Eyelid blink handling
        let cr = d.r, cg = d.g, cb = d.b;
        if (d.isHiddenEye) {
          const bAlpha = blink * aliveWeight;
          if (bAlpha <= 0.01) continue;
          alpha *= bAlpha;
        } else if (d.isEye && blink > 0 && aliveWeight > 0) {
          const mix = blink * aliveWeight;
          cr = Math.round(cr + (skinR - cr) * mix);
          cg = Math.round(cg + (skinG - cg) * mix);
          cb = Math.round(cb + (skinB - cb) * mix);
        }

        if (alpha <= 0.01) continue;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = `rgb(${cr}, ${cg}, ${cb})`;
        ctx.beginPath();
        ctx.arc(x, y, d.radius, 0, Math.PI * 2);
        ctx.fill();

        // Bright core (70% mixed toward white, radius 0.58 * R)
        const mr = Math.round(cr * 0.3 + 255 * 0.7);
        const mg = Math.round(cg * 0.3 + 255 * 0.7);
        const mb = Math.round(cb * 0.3 + 255 * 0.7);
        ctx.fillStyle = `rgb(${mr}, ${mg}, ${mb})`;
        ctx.beginPath();
        ctx.arc(x, y, d.radius * 0.58, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // 4. Skyline drawn on top of everything
    if (skylineCanvas) {
      ctx.drawImage(skylineCanvas, 0, 0, W, H);
    }
  }

  // ---------------------------------------------------------------------------
  // Animation Loop
  // ---------------------------------------------------------------------------
  function tick(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrameMs) / 1000));
    lastFrameMs = now;

    showTime = (showTime + dt) % LOOP_DURATION;
    updateFireworks(dt);
    renderFrame(showTime, false);

    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------------------
  // Loading Photos & Rebuilding
  // ---------------------------------------------------------------------------
  function loadPhotoFromSrc(src) {
    if (!src) {
      welcomeEl.classList.remove("hidden");
      return;
    }
    const img = new Image();
    img.onload = () => {
      loadedImage = img;
      welcomeEl.classList.add("hidden");
      buildShow();
      showTime = 0;
    };
    img.onerror = () => {
      loadedImage = null;
      welcomeEl.classList.remove("hidden");
    };
    img.src = src;
  }

  function handleFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    if (welcomeNameInput.value.trim() && !welcomeEl.classList.contains("hidden")) {
      currentName = welcomeNameInput.value.trim().slice(0, 24);
      localStorage.setItem("droneShowName", currentName);
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      currentPhotoSrc = e.target.result;
      loadPhotoFromSrc(currentPhotoSrc);
    };
    reader.readAsDataURL(file);
  }

  // ---------------------------------------------------------------------------
  // Save Snapshot (Section 8)
  // ---------------------------------------------------------------------------
  function saveSnapshot() {
    if (!loadedImage) return;

    // Preserve live state
    const savedRockets = rockets;
    const savedSparks = sparks;
    const savedFlashes = flashes;
    const savedTime = showTime;

    rockets = [];
    sparks = [];
    flashes = [];

    // Ring of 6 silent bursts around the portrait advanced ~0.55 s
    const cx = faceMeta ? faceMeta.portraitLeft + faceMeta.portraitW * 0.5 : W * 0.5;
    const cy = faceMeta ? faceMeta.portraitTop + faceMeta.portraitH * 0.48 : H * 0.45;
    const rx = faceMeta ? faceMeta.portraitW * 0.65 : W * 0.3;
    const ry = faceMeta ? faceMeta.portraitH * 0.52 : H * 0.3;

    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 - Math.PI * 0.25;
      const bx = clamp(cx + Math.cos(ang) * rx, W * 0.06, W * 0.94);
      const by = clamp(cy + Math.sin(ang) * ry, horizon * 0.08, horizon * 0.85);
      createBurstAt(bx, by, true);
    }

    // Advance sparks & flashes by ~0.55 s in small steps
    const stepDt = 0.05;
    const grav = H * 0.09;
    for (let sStep = 0; sStep < 11; sStep++) {
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i];
        s.life += stepDt;
        const damp = Math.exp(-s.drag * stepDt);
        s.vx *= damp;
        s.vy = s.vy * damp + grav * stepDt;
        s.x += s.vx * stepDt;
        s.y += s.vy * stepDt;
      }
      for (let i = flashes.length - 1; i >= 0; i--) {
        flashes[i].life += stepDt;
      }
    }

    renderFrame(14, true);

    const slug = (currentName.trim() || "portrait")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "portrait";

    const link = document.createElement("a");
    link.download = `${slug}-drone-show.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();

    // Restore live show
    rockets = savedRockets;
    sparks = savedSparks;
    flashes = savedFlashes;
    showTime = savedTime;
    renderFrame(showTime, false);
  }

  // ---------------------------------------------------------------------------
  // UI Events, Keyboard Shortcuts & Resize
  // ---------------------------------------------------------------------------
  function wakeControls() {
    controlsEl.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      controlsEl.classList.add("idle");
    }, 2800);
  }

  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    buildSkyline();
    if (loadedImage) buildShow();
  }

  window.addEventListener("resize", resize);
  window.addEventListener("mousemove", wakeControls);
  window.addEventListener("touchstart", wakeControls, { passive: true });

  // Resume sound on first user click if it was previously on
  window.addEventListener("pointerdown", () => {
    wakeControls();
    if (wantSoundOn && !soundOn) {
      setSoundEnabled(true);
    }
  });

  // Click sky to jump straight to reveal (t = 4.8)
  canvas.addEventListener("click", () => {
    if (loadedImage) showTime = 4.8;
  });

  btnPhoto.addEventListener("click", () => photoInput.click());
  welcomeChooseBtn.addEventListener("click", () => photoInput.click());
  photoInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
      photoInput.value = "";
    }
  });

  btnName.addEventListener("click", () => {
    const next = window.prompt("Name to write in drones (leave empty for none):", currentName);
    if (next === null) return;
    currentName = next.trim().slice(0, 24);
    localStorage.setItem("droneShowName", currentName);
    if (loadedImage) buildShow();
  });

  btnReplay.addEventListener("click", () => {
    showTime = 0;
  });

  btnSave.addEventListener("click", saveSnapshot);

  btnSound.addEventListener("click", (e) => {
    e.stopPropagation();
    setSoundEnabled(!soundOn);
  });

  window.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
    const key = e.key.toUpperCase();
    if (key === "U") photoInput.click();
    else if (key === "N") btnName.click();
    else if (key === "R") { showTime = 0; }
    else if (key === "S") saveSnapshot();
    else if (key === "M") setSoundEnabled(!soundOn);
  });

  // Drag and drop anywhere
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    document.body.classList.add("dragover");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) document.body.classList.remove("dragover");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    document.body.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  });

  // Initialize
  resize();
  updateSoundIcons();
  wakeControls();
  loadPhotoFromSrc(currentPhotoSrc);
  requestAnimationFrame(tick);
})();

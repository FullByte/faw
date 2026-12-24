/*
 * entropy-score-view.js — UI fuer die Song-Entropie im Mixer.
 *
 * Zeigt den aktuellen Entropie-Wert, den 30-Sekunden-Hold als
 * Fortschrittsbalken, den Verlauf als Sparkline mit Schwellwert-Linie
 * (Canvas) und die naechste Auszahlung inkl. Kombi-Boni.
 * UMD: window.EntropyScoreView im Browser, module.exports unter Node.
 */
(function attachEntropyScoreView(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EntropyScoreView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createEntropyScoreViewModule() {
  "use strict";

  function formatValue(value) {
    return (Math.round(value * 100) / 100).toFixed(2).replace(".", ",");
  }

  function formatMult(mult) {
    return `×${(Math.round(mult * 100) / 100).toFixed(2).replace(".", ",")}`;
  }

  function createEntropyScoreView(options) {
    const { document } = options;
    const byId = (id) => document.querySelector(`#${id}`);
    const elements = {
      container: byId("entropy-score"),
      value: byId("song-entropy-value"),
      threshold: byId("entropy-score-threshold"),
      status: byId("entropy-score-status"),
      progressFill: byId("entropy-score-progress-fill"),
      progressLabel: byId("entropy-score-progress-label"),
      payout: byId("entropy-score-payout"),
      payoutDetail: byId("entropy-score-payout-detail"),
      awards: byId("entropy-score-awards"),
      canvas: byId("entropy-score-canvas"),
    };

    function drawSparkline(model) {
      const canvas = elements.canvas;
      if (!canvas || typeof canvas.getContext !== "function") {
        return;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return;
      }
      const width = canvas.width || 520;
      const height = canvas.height || 110;
      ctx.clearRect(0, 0, width, height);
      // Schwellwert-Linie
      const thresholdY = height * (1 - model.threshold);
      ctx.strokeStyle = "rgba(246, 200, 95, 0.7)";
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(0, thresholdY);
      ctx.lineTo(width, thresholdY);
      ctx.stroke();
      ctx.setLineDash([]);
      // Verlauf
      const history = model.history || [];
      if (history.length < 2) {
        return;
      }
      const pointX = (index) => (index / (history.length - 1)) * width;
      const pointY = (value) => height * (1 - Math.min(1, Math.max(0, value)));
      ctx.beginPath();
      ctx.moveTo(pointX(0), pointY(history[0].v));
      for (let index = 1; index < history.length; index += 1) {
        ctx.lineTo(pointX(index), pointY(history[index].v));
      }
      ctx.strokeStyle = "#c5f277";
      ctx.lineWidth = 2;
      ctx.stroke();
      // Flaeche unter der Linie
      ctx.lineTo(pointX(history.length - 1), height);
      ctx.lineTo(pointX(0), height);
      ctx.closePath();
      ctx.fillStyle = "rgba(197, 242, 119, 0.12)";
      ctx.fill();
    }

    // model: { value, threshold, holdSeconds, progress, remaining, payout,
    //           openBets, streak, locked, awards, lastPayout, lastAwardAt, now, history }
    function render(model) {
      if (elements.container) {
        elements.container.dataset.locked = String(Boolean(model.locked));
      }
      if (elements.value) {
        elements.value.value = formatValue(model.value);
      }
      if (elements.threshold) {
        elements.threshold.value = formatValue(model.threshold);
      }
      if (elements.status) {
        const awardAge = model.lastAwardAt !== null && Number.isFinite(model.now)
          ? model.now - model.lastAwardAt
          : Infinity;
        if (model.locked) {
          elements.status.value = "Patch Störgeist nötig · Messung läuft";
        } else if (awardAge <= 5) {
          elements.status.value = `+${model.lastPayout} Scribs!`;
        } else if (model.progress > 0) {
          elements.status.value = `Über Schwellwert · noch ${Math.ceil(model.remaining)} s`;
        } else {
          elements.status.value = `Unter Schwellwert ${formatValue(model.threshold)}`;
        }
      }
      if (elements.progressFill) {
        elements.progressFill.style.setProperty("width", `${Math.round(model.progress * 100)}%`);
      }
      if (elements.progressLabel) {
        const held = Math.floor(model.progress * model.holdSeconds);
        elements.progressLabel.value = model.locked
          ? `0 / ${model.holdSeconds} s`
          : `${held} / ${model.holdSeconds} s`;
      }
      if (elements.payout) {
        elements.payout.value = model.locked ? "–" : String(model.payout.total);
      }
      if (elements.payoutDetail) {
        const parts = [`${model.payout.base} Basis`];
        if (model.payout.comboMult > 1) {
          parts.push(`${formatMult(model.payout.comboMult)} aus ${model.payout.openBets} laufenden Wetten`);
        }
        if (model.payout.streakMult > 1) {
          parts.push(`${formatMult(model.payout.streakMult)} aus Serie ${model.payout.streak}`);
        }
        elements.payoutDetail.value = model.locked ? "" : parts.join(" · ");
      }
      if (elements.awards) {
        elements.awards.value = String(model.awards);
      }
      drawSparkline(model);
    }

    return { render };
  }

  return { createEntropyScoreView, formatValue };
});

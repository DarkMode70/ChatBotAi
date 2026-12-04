/* =========================================================
   MUSEUM 2046 — guide.js
   « Demandez au musée » : the AI guide, a chat bubble in the
   bottom corner of every page (like a messaging app).
   It appears only when the site is served by the museum server
   (mcp-server/). The questions go to /api/chat; the server asks
   an AI, which uses the museum's MCP tools to answer.
   The AI can PREPARE an idea, but only the visitor's click on
   « Confirmer l'envoi » sends it.

   The same file runs on the standalone page of the guide
   (chatbotAI/site/index.html): there, the guide is shown IN the
   page (element [data-guide-inline]) instead of a bubble, and the
   links of the answers lead to the museum (window.GUIDE_MUSEUM_URL).
   ========================================================= */

(function () {
  "use strict";

  if (typeof MuseumApi === "undefined") return;

  const STORAGE_KEY = "museum2046-guide"; // the conversation survives a page change
  const SITE_PAGE = /^\/(index|room|frise|visite|collection|contribuer|credits)\.html$/;
  const SUGGESTIONS = ["Quelles salles visiter ?", "Une œuvre réelle sur l’eau ?", "Prépare-moi une visite de 5 minutes", "J’ai une idée d’invention"];

  /* Standalone page: the guide in the page, links towards the museum's address (empty = plain text) */
  const mount = document.querySelector("[data-guide-inline]");
  const MUSEUM_URL = mount ? String(window.GUIDE_MUSEUM_URL || "").trim().replace(/\/+$/, "") : null;

  /* escapeHTML comes from js/main.js in the museum; the standalone page does not load main.js */
  const escapeText = typeof escapeHTML === "function" ? escapeHTML : function (text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  };

  const ICON = `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 3C6.5 3 2 6.9 2 11.7c0 2.4 1.1 4.6 3 6.2L4.3 21.4c-.1.4.3.7.7.5l3.9-1.9c1 .3 2 .4 3.1.4 5.5 0 10-3.9 10-8.7S17.5 3 12 3Zm-4.5 9.9a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Zm4.5 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Zm4.5 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Z"/></svg>`;

  let history = [];
  let busy = false;
  let ui = null;

  function save() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ history: history, open: ui && !ui.panel.hidden }));
    } catch (error) {
      /* private browsing: the conversation is simply not kept */
    }
  }

  function restore() {
    try {
      const data = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null");
      if (data && Array.isArray(data.history)) {
        history = data.history.filter(function (message) {
          return message && (message.role === "user" || message.role === "assistant") && typeof message.content === "string";
        }).slice(-12);
      }
      return Boolean(data && data.open);
    } catch (error) {
      return false;
    }
  }

  /* ---------- Safe display of the AI's text ---------- */
  function siteLink(address) {
    try {
      if (MUSEUM_URL === null) {
        const url = new URL(address, window.location.href);
        return SITE_PAGE.test(url.pathname) ? url.pathname.slice(1) + url.search + url.hash : null;
      }
      /* Standalone page: only the museum's own pages, at the museum's address */
      if (!MUSEUM_URL) return null;
      const museum = new URL(MUSEUM_URL + "/");
      const url = new URL(address, museum);
      const page = url.pathname.slice(museum.pathname.length - 1);
      return url.origin === museum.origin && url.pathname.startsWith(museum.pathname) && SITE_PAGE.test(page) ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  /* The AI writes simple Markdown: links, **bold**, lists. Everything is escaped first;
     only links to the pages of this museum become clickable. */
  function inline(text) {
    return escapeText(text)
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (match, label, address) {
        const href = siteLink(address.replace(/&amp;/g, "&"));
        return href ? `<a href="${escapeText(href)}">${label}</a>` : label;
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  function renderText(text) {
    return String(text).trim().split(/\n{2,}/).map(function (block) {
      const lines = block.split("\n");
      if (lines.every(function (line) { return /^\s*([-*•]|\d+[.)])\s+/.test(line); })) {
        return "<ul>" + lines.map(function (line) {
          return "<li>" + inline(line.replace(/^\s*([-*•]|\d+[.)])\s+/, "")) + "</li>";
        }).join("") + "</ul>";
      }
      return "<p>" + lines.map(inline).join("<br>") + "</p>";
    }).join("");
  }

  /* ---------- Building the bubble and the window ---------- */
  function build() {
    const launcher = document.createElement("button");
    launcher.type = "button";
    launcher.className = "guide-launcher";
    launcher.setAttribute("aria-expanded", "false");
    launcher.setAttribute("aria-controls", "guide-panel");
    launcher.innerHTML = `${ICON}<span class="guide-launcher__label">Demandez au musée</span>`;

    const panel = document.createElement("section");
    panel.className = "guide-panel";
    panel.id = "guide-panel";
    panel.hidden = true;
    panel.setAttribute("aria-labelledby", "guide-panel-title");
    panel.innerHTML = `
      <header class="guide-panel__header">
        <span class="guide-panel__avatar" aria-hidden="true">${ICON}</span>
        <div class="guide-panel__heading">
          <h2 class="guide-panel__title" id="guide-panel-title">Le guide du musée</h2>
          <p class="guide-panel__subtitle">IA reliée au serveur MCP du MUSEUM 2046</p>
        </div>
        <button type="button" class="guide-panel__icon" data-guide-reset title="Nouvelle conversation" aria-label="Nouvelle conversation">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7Z"/></svg>
        </button>
        <button type="button" class="guide-panel__icon" data-guide-close aria-label="Fermer le guide">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z"/></svg>
        </button>
      </header>
      <div class="guide__log" role="log" aria-live="polite" aria-label="Conversation avec le guide" data-guide-log></div>
      <div class="guide__suggestions" data-guide-suggestions>
        ${SUGGESTIONS.map(function (text) { return `<button type="button" class="guide__chip" data-guide-ask>${text}</button>`; }).join("")}
      </div>
      <form class="guide__form" data-guide-form novalidate>
        <label class="visually-hidden" for="guide-question">Votre question au guide</label>
        <textarea class="guide__input" id="guide-question" name="question" rows="1" maxlength="1000" placeholder="Écrivez votre question…"></textarea>
        <button type="submit" class="guide__send" aria-label="Envoyer la question">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.3 10l12.6 2-12.6 2 .1 6.4Z"/></svg>
        </button>
      </form>
      <p class="guide__status" data-guide-status role="status"></p>
      <p class="guide__note">IA : elle peut se tromper. Vérifiez sur les fiches des œuvres. N’écrivez aucune information personnelle.</p>`;

    const parts = {
      panel: panel,
      log: panel.querySelector("[data-guide-log]"),
      form: panel.querySelector("[data-guide-form]"),
      field: panel.querySelector("#guide-question"),
      send: panel.querySelector(".guide__send"),
      status: panel.querySelector("[data-guide-status]"),
      suggestions: panel.querySelector("[data-guide-suggestions]")
    };

    /* Standalone page: the panel is part of the page, always open, without a bubble */
    if (mount) {
      panel.classList.add("guide-panel--inline");
      panel.hidden = false;
      panel.querySelector("[data-guide-close]").remove();
      mount.replaceChildren(panel);
      return Object.assign(parts, { launcher: null });
    }

    /* Both live in a labelled landmark, so screen-reader users can find the guide */
    const home = document.createElement("aside");
    home.className = "guide-widget";
    home.setAttribute("aria-label", "Guide IA du musée");
    home.append(panel, launcher);
    document.body.appendChild(home);
    return Object.assign(parts, { launcher: launcher });
  }

  /* ---------- Messages ---------- */
  function addMessage(role, html, extraClass) {
    const item = document.createElement("div");
    item.className = "guide__message guide__message--" + role + (extraClass ? " " + extraClass : "");
    item.innerHTML = `<p class="guide__author">${role === "user" ? "Vous" : "Le guide"}</p><div class="guide__text">${html}</div>`;
    ui.log.appendChild(item);
    ui.log.scrollTop = ui.log.scrollHeight;
    return item;
  }

  function addTools(item, tools) {
    if (!tools || !tools.length) return;
    const names = Array.from(new Set(tools.map(function (tool) { return tool.nom; })));
    const box = document.createElement("p");
    box.className = "guide__tools";
    box.innerHTML = "Outils MCP : " + names.map(function (name) { return `<code>${escapeText(name)}</code>`; }).join(" ");
    item.appendChild(box);
  }

  function welcome() {
    addMessage("guide", "<p>Bonjour ! Je suis le guide du MUSEUM 2046. Demandez-moi une œuvre, une salle, une visite, ou proposez-moi votre idée d’invention pour 2046.</p>");
  }

  /* The idea prepared by the AI: the visitor decides */
  function addConfirmation(action) {
    const preview = action.apercu || {};
    const room = typeof findRoom === "function" ? findRoom(preview.salle) : null;
    const rows = [
      ["Invention", preview.titre],
      ["Salle", room ? room.number + " " + room.title : preview.salle],
      ["Année", preview.annee],
      ["Problème", preview.probleme],
      ["Fonctionnement", preview.fonctionnement],
      ["Par", preview.auteur]
    ].filter(function (row) { return row[1] !== undefined && row[1] !== ""; });

    const card = addMessage("guide", `
      <p><strong>Aperçu de votre idée</strong> (pas encore envoyée)</p>
      <dl class="guide__preview">${rows.map(function (row) {
        return `<div><dt>${row[0]}</dt><dd>${escapeText(String(row[1]))}</dd></div>`;
      }).join("")}</dl>
      <div class="guide__actions">
        <button type="button" class="btn btn--primary" data-guide-confirm>Confirmer l’envoi</button>
        <button type="button" class="btn btn--ghost" data-guide-cancel>Annuler</button>
      </div>
      <p class="guide__result" role="status"></p>`, "guide__message--action");

    const confirmButton = card.querySelector("[data-guide-confirm]");
    const cancelButton = card.querySelector("[data-guide-cancel]");
    const result = card.querySelector(".guide__result");

    function close(message) {
      confirmButton.remove();
      cancelButton.remove();
      result.innerHTML = message;
      ui.log.scrollTop = ui.log.scrollHeight;
    }

    confirmButton.addEventListener("click", function () {
      confirmButton.disabled = true;
      cancelButton.disabled = true;
      MuseumApi.confirmIdea(action.arguments, action.code).then(function (response) {
        if (response.status === 201) {
          const gallery = siteLink("contribuer.html#gallery-title");
          close(`${escapeText(response.data.message)}${gallery ? ` <a href="${escapeText(gallery)}">Voir la salle des visiteurs</a>.` : ""}`);
          history.push({ role: "assistant", content: "L’idée a été envoyée au musée par le visiteur. Elle attend la validation d’un conservateur." });
          save();
        } else {
          confirmButton.disabled = false;
          cancelButton.disabled = false;
          result.textContent = response.data.erreur || "L’envoi n’a pas fonctionné. Réessayez.";
        }
        ui.field.focus();
      });
    });

    cancelButton.addEventListener("click", function () {
      close("Envoi annulé : rien n’a été enregistré.");
      history.push({ role: "assistant", content: "Le visiteur a annulé l’envoi de son idée." });
      save();
      ui.field.focus();
    });
  }

  /* ---------- Asking ---------- */
  let slowTimer = 0;

  function setBusy(value) {
    busy = value;
    ui.send.disabled = value;
    ui.suggestions.querySelectorAll("button").forEach(function (button) { button.disabled = value; });
    ui.status.textContent = value ? "Le guide cherche dans le musée…" : "";
    window.clearTimeout(slowTimer);
    /* A slow AI service: say so, instead of leaving the visitor in doubt */
    if (value) {
      slowTimer = window.setTimeout(function () {
        if (busy) ui.status.textContent = "Le service d’IA est lent en ce moment, la réponse arrive…";
      }, 12000);
    }
  }

  function ask(question) {
    const text = question.trim();
    if (!text || busy) return;
    if (text.length > 1000) {
      ui.status.textContent = "Votre question est trop longue (1 000 caractères maximum).";
      return;
    }
    ui.suggestions.hidden = true;
    addMessage("user", renderText(text));
    history.push({ role: "user", content: text });
    while (history.length > 12) history.shift();
    ui.field.value = "";
    autosize();
    setBusy(true);

    MuseumApi.chat(history).then(function (response) {
      setBusy(false);
      if (response.status !== 200) {
        history.pop(); /* not answered: the question can be asked again */
        addMessage("guide", renderText(response.data.erreur || "Le guide ne répond pas pour le moment. Réessayez dans un instant."), "guide__message--error");
        save();
        return;
      }
      const item = addMessage("guide", renderText(response.data.reponse));
      addTools(item, response.data.outils);
      history.push({ role: "assistant", content: String(response.data.reponse).slice(0, 1500) });
      save();
      if (response.data.action && response.data.action.type === "proposer_idee") addConfirmation(response.data.action);
    });
  }

  function autosize() {
    ui.field.style.height = "auto";
    ui.field.style.height = Math.min(ui.field.scrollHeight, 120) + "px";
  }

  /* ---------- Opening and closing ---------- */
  function open(moveFocus) {
    if (!ui.launcher) return; // standalone page: always open
    ui.panel.hidden = false;
    ui.launcher.setAttribute("aria-expanded", "true");
    ui.launcher.setAttribute("aria-label", "Fermer le guide du musée");
    ui.launcher.classList.add("is-open");
    ui.launcher.classList.remove("is-tucked");
    ui.log.scrollTop = ui.log.scrollHeight;
    if (moveFocus !== false && !ui.field.disabled) ui.field.focus();
    save();
  }

  function close() {
    if (!ui.launcher) return; // standalone page: always open
    ui.panel.hidden = true;
    ui.launcher.setAttribute("aria-expanded", "false");
    ui.launcher.removeAttribute("aria-label");
    ui.launcher.classList.remove("is-open");
    ui.launcher.focus();
    save();
  }

  function reset() {
    history = [];
    ui.log.replaceChildren();
    ui.suggestions.hidden = false;
    welcome();
    save();
    ui.field.focus();
  }

  function start(health) {
    ui = build();
    const wasOpen = restore();

    if (!health.chat) {
      ui.field.disabled = true;
      ui.send.disabled = true;
      ui.suggestions.hidden = true;
      addMessage("guide", mount
        ? `<p>${escapeText(mount.dataset.sansCle || "Le guide IA n’est pas encore activé sur ce serveur : il lui faut une clé d’API.")}</p>`
        : "<p>Le guide IA n’est pas encore activé sur ce serveur : il lui faut une clé d’API (voir le README du dossier <code>mcp-server</code>). Vous pouvez déjà brancher votre propre assistant IA sur l’adresse <code>/mcp</code> du musée.</p>");
    } else {
      welcome();
      /* Coming back from another page: show the conversation again */
      history.forEach(function (message) {
        addMessage(message.role === "user" ? "user" : "guide", renderText(message.content));
      });
      if (history.length) ui.suggestions.hidden = true;
    }

    if (ui.launcher) {
      ui.launcher.addEventListener("click", function () {
        if (ui.panel.hidden) open(true);
        else close();
      });
      ui.panel.querySelector("[data-guide-close]").addEventListener("click", close);
    }
    ui.panel.querySelector("[data-guide-reset]").addEventListener("click", reset);
    ui.panel.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && ui.launcher) {
        event.stopPropagation();
        close();
      }
    });
    ui.form.addEventListener("submit", function (event) {
      event.preventDefault();
      ask(ui.field.value);
    });
    /* Enter sends, Shift + Enter goes to the next line */
    ui.field.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        ask(ui.field.value);
      }
    });
    ui.field.addEventListener("input", autosize);
    ui.suggestions.addEventListener("click", function (event) {
      const button = event.target.closest("[data-guide-ask]");
      if (button) ask(button.textContent);
    });

    /* On a phone, the bubble steps aside while the Pingu touch buttons are on screen */
    const touch = document.querySelector(".game-touch");
    if (touch && ui.launcher && "IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        ui.launcher.classList.toggle("is-tucked", entries[0].isIntersecting && ui.panel.hidden);
      }).observe(touch);
    }

    /* Reopened after a page change, without stealing the keyboard focus */
    if (wasOpen) open(false);
  }

  /* Standalone page opened without its server: say how to start it */
  function startOffline() {
    ui = build();
    ui.field.disabled = true;
    ui.send.disabled = true;
    ui.suggestions.hidden = true;
    addMessage("guide", `<p>${escapeText(mount.dataset.sansServeur || "Le guide a besoin de son serveur pour répondre.")}</p>`);
  }

  /* Only with the museum server (or the guide's own server, on the standalone page) */
  MuseumApi.getHealth().then(function (health) {
    if (health && health.ok) start(health);
    else if (mount) startOffline();
  });
})();

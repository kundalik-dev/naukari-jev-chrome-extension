(() => {
  // ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/content/extract.ts
  var SEL = {
    /** A whole search-result card. `data-job-id` is our stable cache key. */
    card: ".srp-jobtuple-wrapper[data-job-id]",
    title: "a.title",
    company: "a.comp-name",
    postedBy: ".client-company-name a",
    rating: "a.rating .main-2",
    reviews: "a.review",
    experience: ".exp-wrap .expwdth",
    salary: ".sal-wrap span[title]",
    location: ".loc-wrap .locWdth",
    teaser: ".job-desc",
    tags: "ul.tags-gt li",
    postedAgo: ".job-post-day"
  };
  var WORK_MODES = ["Remote", "Hybrid", "On-site", "Onsite", "Work from office"];
  function txt(root, sel) {
    const el = root.querySelector(sel);
    if (!el) return null;
    const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return t || null;
  }
  function titleOrText(root, sel) {
    const el = root.querySelector(sel);
    if (!el) return null;
    const attr = el.getAttribute("title");
    if (attr && attr.trim()) return attr.trim();
    const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return t || null;
  }
  function num(s) {
    if (!s) return null;
    const m = s.replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    return m ? Number(m[0]) : null;
  }
  function parseExperience(text) {
    if (!text) return null;
    if (/not disclosed/i.test(text)) return null;
    const plus = text.match(/(\d+(?:\.\d+)?)\s*\+/);
    if (plus?.[1] !== void 0) return { min: Number(plus[1]), max: null };
    const nums = text.match(/\d+(?:\.\d+)?/g);
    if (!nums?.length) return null;
    if (nums.length === 1) return { min: Number(nums[0]), max: Number(nums[0]) };
    return { min: Number(nums[0]), max: Number(nums[1]) };
  }
  function parseSalaryLpa(text) {
    if (!text) return null;
    if (/not disclosed/i.test(text)) return null;
    const nums = text.match(/\d+(?:\.\d+)?/g);
    if (!nums?.length) return null;
    const scale = /cr|crore/i.test(text) ? 100 : 1;
    const a = Number(nums[0]) * scale;
    const b = nums[1] !== void 0 ? Number(nums[1]) * scale : a;
    return { min: a, max: b };
  }
  function parseLocation(text) {
    if (!text) return { workMode: null, locations: [] };
    let rest = text;
    let workMode = null;
    const dash = text.indexOf(" - ");
    if (dash > -1) {
      const head = text.slice(0, dash).trim();
      const hit = WORK_MODES.find((m) => m.toLowerCase() === head.toLowerCase());
      if (hit) {
        workMode = hit === "Onsite" || hit === "Work from office" ? "On-site" : hit;
        rest = text.slice(dash + 3);
      }
    }
    const locations = rest.split(/[,/]/).map((s) => s.trim()).filter((s) => s.length > 0 && !/^\(.*\)$/.test(s));
    return { workMode, locations };
  }
  function cleanTeaser(text) {
    if (!text) return null;
    const t = text.replace(/\s+/g, " ").replace(/\s*\.{2,}\s*$/, "").replace(/\s*…\s*$/, "").trim();
    return t || null;
  }
  function extractCard(el) {
    const jobId = el.getAttribute("data-job-id");
    if (!jobId) throw new Error("extractCard: element has no data-job-id");
    const titleEl = el.querySelector(SEL.title);
    const experienceText = titleOrText(el, SEL.experience);
    const salaryText = titleOrText(el, SEL.salary);
    const locationText = titleOrText(el, SEL.location);
    const { workMode, locations } = parseLocation(locationText);
    const postedByRaw = titleOrText(el, SEL.postedBy);
    return {
      jobId,
      title: titleEl?.getAttribute("title")?.trim() || txt(el, SEL.title) || "",
      url: titleEl?.getAttribute("href") ?? "",
      company: titleOrText(el, SEL.company) ?? "",
      // "Posted by Careernet" -> "Careernet"
      postedBy: postedByRaw ? postedByRaw.replace(/^posted by\s*/i, "").trim() || null : null,
      companyRating: num(txt(el, SEL.rating)),
      reviewCount: num(txt(el, SEL.reviews)),
      experienceText,
      experienceYears: parseExperience(experienceText),
      salaryText,
      salaryLpa: parseSalaryLpa(salaryText),
      workMode,
      locations,
      skillTags: [...el.querySelectorAll(SEL.tags)].map((n) => (n.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean),
      teaser: cleanTeaser(txt(el, SEL.teaser)),
      postedAgo: txt(el, SEL.postedAgo)
    };
  }

  // ../../../../../private/var/folders/9j/x4187l0508z5zf91cbrgpgqr0000gn/T/njv-smoke-src/content/listing.ts
  var states = /* @__PURE__ */ new Map();
  var settings = null;
  var send = (msg) => chrome.runtime.sendMessage(msg);
  var COLOUR_CLASSES = ["njv-green", "njv-orange", "njv-red", "njv-grey", "njv-pending"];
  function paint(el, state) {
    el.classList.remove(...COLOUR_CLASSES);
    el.classList.add("njv-card");
    if (state === "pending") {
      el.classList.add("njv-pending");
      setBadge(el, "\u2026", "Scoring\u2026", "grey");
      return;
    }
    const colour = state.colour;
    el.classList.add(`njv-${colour}`);
    el.classList.toggle("njv-fade", colour === "red" && settings?.fadeRed !== false);
    el.classList.toggle("njv-hidden", colour === "red" && settings?.hideRed === true);
    const label = state.fitScore != null ? `${state.fitScore.toFixed(1)}${state.seniority ? ` \xB7 ${state.seniority}` : ""}` : "?";
    setBadge(el, label, state.reason, colour);
  }
  function setBadge(el, label, tooltip, colour) {
    let badge = el.querySelector(".njv-badge");
    if (!badge) {
      badge = document.createElement("button");
      badge.className = "njv-badge";
      badge.type = "button";
      badge.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void openPanel(el);
      });
      el.appendChild(badge);
    }
    badge.dataset.colour = colour;
    badge.textContent = label;
    badge.title = `${tooltip}

Click for a full-description analysis`;
  }
  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s;
    return d.innerHTML;
  }
  var chips = (items) => items.length ? items.map((s) => `<span class="njv-chip">${esc(s)}</span>`).join("") : "<em>none</em>";
  async function openPanel(card) {
    const existing = card.querySelector(".njv-panel");
    if (existing) {
      existing.remove();
      return;
    }
    const panel = document.createElement("div");
    panel.className = "njv-panel";
    panel.innerHTML = '<div class="njv-panel-loading">Opening the job page and reading the full description\u2026</div>';
    card.appendChild(panel);
    let job;
    try {
      job = extractCard(card);
    } catch {
      panel.innerHTML = '<div class="njv-panel-error">Could not read this card.</div>';
      return;
    }
    const res = await send({ type: "DEEP", job });
    if (!res?.ok || !res.analysis) {
      panel.innerHTML = `<div class="njv-panel-error">${esc(res?.error ?? "Analysis failed")}</div>`;
      return;
    }
    const a = res.analysis;
    panel.innerHTML = `
    <div class="njv-panel-verdict">${esc(a.verdictLine)}</div>
    <div class="njv-panel-grid">
      <div><h4>You have</h4><div class="njv-chips njv-have">${chips(a.matchedSkills)}</div></div>
      <div><h4>You lack</h4><div class="njv-chips njv-lack">${chips(a.missingSkills)}</div></div>
    </div>
    ${a.seniorityRead ? `<p class="njv-panel-note">${esc(a.seniorityRead)}</p>` : ""}
    ${a.emphasise.length ? `<h4>Lead with</h4><ul class="njv-panel-list">${a.emphasise.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    ${a.coverLine ? `<h4>Opening line</h4><blockquote class="njv-panel-quote">${esc(a.coverLine)}</blockquote>` : ""}
    <div class="njv-panel-foot">Full description read \xB7 ${a.costUsd ? `$${a.costUsd.toFixed(4)}` : "cached"}</div>`;
  }
  var io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const el = e.target;
        const jobId = el.dataset["jobId"];
        if (!jobId) continue;
        if (!e.isIntersecting) {
          if (states.get(jobId) === "pending") {
            void chrome.runtime.sendMessage({ type: "SCORE_CANCEL", jobId });
            states.delete(jobId);
            el.classList.remove("njv-pending");
          }
          continue;
        }
        const known = states.get(jobId);
        if (known) {
          if (known !== "pending") paint(el, known);
          continue;
        }
        states.set(jobId, "pending");
        paint(el, "pending");
        let job;
        try {
          job = extractCard(el);
        } catch {
          states.delete(jobId);
          continue;
        }
        send({ type: "SCORE", job }).then((v) => {
          if (!v) return;
          states.set(jobId, v);
          if (el.dataset["jobId"] === jobId) paint(el, v);
        }).catch(() => states.delete(jobId));
      }
    },
    // Score a little before the card is actually on screen, so the colour is
    // already there by the time it arrives.
    { rootMargin: "400px 0px", threshold: 0 }
  );
  function attachAll() {
    for (const el of document.querySelectorAll(SEL.card)) {
      const jobId = el.dataset["jobId"];
      if (!jobId) continue;
      if (el.dataset["njvFor"] === jobId) continue;
      if (el.dataset["njvFor"]) {
        el.classList.remove(...COLOUR_CLASSES, "njv-fade", "njv-hidden");
        el.querySelector(".njv-badge")?.remove();
        el.querySelector(".njv-panel")?.remove();
      }
      el.dataset["njvFor"] = jobId;
      io.observe(el);
    }
  }
  var rescanTimer;
  function scheduleRescan() {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(attachAll, 150);
  }
  async function boot() {
    settings = await send({ type: "GET_SETTINGS" }).catch(() => null);
    if (settings && !settings.enabled) return;
    attachAll();
    new MutationObserver(scheduleRescan).observe(document.body, { childList: true, subtree: true });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes["settings"]) return;
      settings = changes["settings"].newValue;
      for (const el of document.querySelectorAll(SEL.card)) {
        const id = el.dataset["jobId"];
        const st = id ? states.get(id) : void 0;
        if (st && st !== "pending") paint(el, st);
      }
    });
  }
  void boot();
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vLi4vLi4vLi4vLi4vLi4vLi4vcHJpdmF0ZS92YXIvZm9sZGVycy85ai94NDE4N2wwNTA4ejV6ZjkxY2JyZ3BncXIwMDAwZ24vVC9uanYtc21va2Utc3JjL2NvbnRlbnQvZXh0cmFjdC50cyIsICIuLi8uLi8uLi8uLi8uLi8uLi8uLi9wcml2YXRlL3Zhci9mb2xkZXJzLzlqL3g0MTg3bDA1MDh6NXpmOTFjYnJncGdxcjAwMDBnbi9UL25qdi1zbW9rZS1zcmMvY29udGVudC9saXN0aW5nLnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyJpbXBvcnQgdHlwZSB7IEpvYkNhcmQsIEpvYkRldGFpbCwgUmFuZ2UgfSBmcm9tICcuLi9zaGFyZWQvdHlwZXMudHMnO1xuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIEV2ZXJ5IE5hdWtyaSBzZWxlY3RvciBpbiB0aGUgcHJvamVjdCBsaXZlcyBoZXJlLiBXaGVuIE5hdWtyaSBzaGlwcyBhXG4vLyByZWRlc2lnbiwgdGhpcyBpcyB0aGUgb25seSBmaWxlIHRoYXQgc2hvdWxkIG5lZWQgdG91Y2hpbmcuXG4vL1xuLy8gVHdvIGRpZmZlcmVudCBuYW1pbmcgcmVnaW1lcyBhcmUgaW4gcGxheTpcbi8vXG4vLyAgIFNlYXJjaCByZXN1bHRzIChTUlApICAtIHBsYWluLCBzdGFibGUgY2xhc3MgbmFtZXM6IC5zcnAtam9idHVwbGUtd3JhcHBlcixcbi8vICAgICAgICAgICAgICAgICAgICAgICAgICAgLmNvbXAtbmFtZSwgLnRhZ3MtZ3QuIFNhZmUgdG8gbWF0Y2ggZXhhY3RseS5cbi8vICAgSm9iIGRldGFpbCBwYWdlICAgICAgIC0gQ1NTLW1vZHVsZSBuYW1lcyB3aXRoIGEgYnVpbGQgaGFzaCBhcHBlbmRlZCwgZS5nLlxuLy8gICAgICAgICAgICAgICAgICAgICAgICAgICBzdHlsZXNfSkRDX19kYW5nLWlubmVyLWh0bWxfX2gwSzR0LiBUaGUgaGFzaFxuLy8gICAgICAgICAgICAgICAgICAgICAgICAgICBDSEFOR0VTIG9uIGV2ZXJ5IE5hdWtyaSByZWJ1aWxkLCBzbyB0aGVzZSBtdXN0IGJlXG4vLyAgICAgICAgICAgICAgICAgICAgICAgICAgIG1hdGNoZWQgb24gdGhlIHN0YWJsZSBtaWRkbGUgc2VnbWVudCBvbmx5LCB3aXRoXG4vLyAgICAgICAgICAgICAgICAgICAgICAgICAgIFtjbGFzcyo9XCIuLi5cIl0uIE5ldmVyIGhhcmQtY29kZSB0aGUgZnVsbCBjbGFzcy5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG5leHBvcnQgY29uc3QgU0VMID0ge1xuICAvKiogQSB3aG9sZSBzZWFyY2gtcmVzdWx0IGNhcmQuIGBkYXRhLWpvYi1pZGAgaXMgb3VyIHN0YWJsZSBjYWNoZSBrZXkuICovXG4gIGNhcmQ6ICcuc3JwLWpvYnR1cGxlLXdyYXBwZXJbZGF0YS1qb2ItaWRdJyxcbiAgdGl0bGU6ICdhLnRpdGxlJyxcbiAgY29tcGFueTogJ2EuY29tcC1uYW1lJyxcbiAgcG9zdGVkQnk6ICcuY2xpZW50LWNvbXBhbnktbmFtZSBhJyxcbiAgcmF0aW5nOiAnYS5yYXRpbmcgLm1haW4tMicsXG4gIHJldmlld3M6ICdhLnJldmlldycsXG4gIGV4cGVyaWVuY2U6ICcuZXhwLXdyYXAgLmV4cHdkdGgnLFxuICBzYWxhcnk6ICcuc2FsLXdyYXAgc3Bhblt0aXRsZV0nLFxuICBsb2NhdGlvbjogJy5sb2Mtd3JhcCAubG9jV2R0aCcsXG4gIHRlYXNlcjogJy5qb2ItZGVzYycsXG4gIHRhZ3M6ICd1bC50YWdzLWd0IGxpJyxcbiAgcG9zdGVkQWdvOiAnLmpvYi1wb3N0LWRheScsXG59IGFzIGNvbnN0O1xuXG4vKiogRGV0YWlsLXBhZ2Ugc2VsZWN0b3JzLiBTdWJzdHJpbmcgZm9ybSBvbmx5IC0gc2VlIHRoZSBub3RlIGFib3ZlLiAqL1xuZXhwb3J0IGNvbnN0IERFVEFJTF9TRUwgPSB7XG4gIHRpdGxlOiAnW2NsYXNzKj1cImpkLWhlYWRlci10aXRsZVwiXScsXG4gIGNvbXBhbnk6ICdbY2xhc3MqPVwiamQtaGVhZGVyLWNvbXAtbmFtZVwiXSBhLCBbY2xhc3MqPVwiY29tcC1uYW1lXCJdIGEsIFtjbGFzcyo9XCJjb21wLW5hbWVcIl0nLFxuICBleHBlcmllbmNlOiAnW2NsYXNzKj1cImpoY19fZXhwXCJdJyxcbiAgc2FsYXJ5OiAnW2NsYXNzKj1cImpoY19fc2FsYXJ5XCJdJyxcbiAgbG9jYXRpb246ICdbY2xhc3MqPVwiamhjX19sb2NhdGlvblwiXScsXG4gIGRlc2NyaXB0aW9uOiAnW2NsYXNzKj1cImRhbmctaW5uZXItaHRtbFwiXScsXG4gIGtleVNraWxsczogJ1tjbGFzcyo9XCJrZXktc2tpbGxcIl0gYSwgW2NsYXNzKj1cImtleS1za2lsbFwiXSBzcGFuJyxcbiAgb3RoZXJEZXRhaWxzOiAnW2NsYXNzKj1cIm90aGVyLWRldGFpbHNcIl0nLFxuICBkZXRhaWxSb3c6ICdbY2xhc3MqPVwiZGV0YWlsc1wiXScsXG59IGFzIGNvbnN0O1xuXG5jb25zdCBXT1JLX01PREVTID0gWydSZW1vdGUnLCAnSHlicmlkJywgJ09uLXNpdGUnLCAnT25zaXRlJywgJ1dvcmsgZnJvbSBvZmZpY2UnXSBhcyBjb25zdDtcblxuLy8gLS0tIHNtYWxsIERPTSBoZWxwZXJzIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIHRleHRDb250ZW50IChub3QgaW5uZXJUZXh0KSB0aHJvdWdob3V0LCBzbyB0aGUgc2FtZSBjb2RlIHJ1bnMgdW5kZXJcbi8vIGxpbmtlZG9tIGluIHRlc3RzIGFzIGluIGEgcmVhbCBicm93c2VyLlxuXG5mdW5jdGlvbiB0eHQocm9vdDogUGFyZW50Tm9kZSwgc2VsOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcbiAgY29uc3QgZWwgPSByb290LnF1ZXJ5U2VsZWN0b3Ioc2VsKTtcbiAgaWYgKCFlbCkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHQgPSAoZWwudGV4dENvbnRlbnQgPz8gJycpLnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKCk7XG4gIHJldHVybiB0IHx8IG51bGw7XG59XG5cbi8qKiBQcmVmZXIgdGhlIGB0aXRsZWAgYXR0cmlidXRlOiBOYXVrcmkgcHV0cyB0aGUgdW50cnVuY2F0ZWQgdmFsdWUgdGhlcmUuICovXG5mdW5jdGlvbiB0aXRsZU9yVGV4dChyb290OiBQYXJlbnROb2RlLCBzZWw6IHN0cmluZyk6IHN0cmluZyB8IG51bGwge1xuICBjb25zdCBlbCA9IHJvb3QucXVlcnlTZWxlY3RvcihzZWwpO1xuICBpZiAoIWVsKSByZXR1cm4gbnVsbDtcbiAgY29uc3QgYXR0ciA9IGVsLmdldEF0dHJpYnV0ZSgndGl0bGUnKTtcbiAgaWYgKGF0dHIgJiYgYXR0ci50cmltKCkpIHJldHVybiBhdHRyLnRyaW0oKTtcbiAgY29uc3QgdCA9IChlbC50ZXh0Q29udGVudCA/PyAnJykucmVwbGFjZSgvXFxzKy9nLCAnICcpLnRyaW0oKTtcbiAgcmV0dXJuIHQgfHwgbnVsbDtcbn1cblxuZnVuY3Rpb24gbnVtKHM6IHN0cmluZyB8IG51bGwpOiBudW1iZXIgfCBudWxsIHtcbiAgaWYgKCFzKSByZXR1cm4gbnVsbDtcbiAgY29uc3QgbSA9IHMucmVwbGFjZSgvLC9nLCAnJykubWF0Y2goLy0/XFxkKyhcXC5cXGQrKT8vKTtcbiAgcmV0dXJuIG0gPyBOdW1iZXIobVswXSkgOiBudWxsO1xufVxuXG4vLyAtLS0gcGFyc2VycyAoZXhwb3J0ZWQgc28gdGhleSBjYW4gYmUgdW5pdC10ZXN0ZWQgZGlyZWN0bHkpIC0tLS0tLS0tLS0tLS0tLVxuXG4vKiogXCI0LTcgWXJzXCIgLT4ge21pbjo0LG1heDo3fSAgIFwiMTArIFlyc1wiIC0+IHttaW46MTAsbWF4Om51bGx9ICAgXCJOb3QgRGlzY2xvc2VkXCIgLT4gbnVsbCAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlRXhwZXJpZW5jZSh0ZXh0OiBzdHJpbmcgfCBudWxsKTogUmFuZ2UgfCBudWxsIHtcbiAgaWYgKCF0ZXh0KSByZXR1cm4gbnVsbDtcbiAgaWYgKC9ub3QgZGlzY2xvc2VkL2kudGVzdCh0ZXh0KSkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHBsdXMgPSB0ZXh0Lm1hdGNoKC8oXFxkKyg/OlxcLlxcZCspPylcXHMqXFwrLyk7XG4gIGlmIChwbHVzPy5bMV0gIT09IHVuZGVmaW5lZCkgcmV0dXJuIHsgbWluOiBOdW1iZXIocGx1c1sxXSksIG1heDogbnVsbCB9O1xuICBjb25zdCBudW1zID0gdGV4dC5tYXRjaCgvXFxkKyg/OlxcLlxcZCspPy9nKTtcbiAgaWYgKCFudW1zPy5sZW5ndGgpIHJldHVybiBudWxsO1xuICBpZiAobnVtcy5sZW5ndGggPT09IDEpIHJldHVybiB7IG1pbjogTnVtYmVyKG51bXNbMF0pLCBtYXg6IE51bWJlcihudW1zWzBdKSB9O1xuICByZXR1cm4geyBtaW46IE51bWJlcihudW1zWzBdKSwgbWF4OiBOdW1iZXIobnVtc1sxXSkgfTtcbn1cblxuLyoqXG4gKiBcIjUtMTIgTGFjcyBQQVwiIC0+IHttaW46NSxtYXg6MTJ9ICAgXCIxMiBMYWNzIFBBXCIgLT4ge21pbjoxMixtYXg6MTJ9XG4gKiBDcm9yZSB2YWx1ZXMgYXJlIGNvbnZlcnRlZCB0byBsYWtocy4gXCJOb3QgRGlzY2xvc2VkXCIgLT4gbnVsbC5cbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlU2FsYXJ5THBhKHRleHQ6IHN0cmluZyB8IG51bGwpOiBSYW5nZSB8IG51bGwge1xuICBpZiAoIXRleHQpIHJldHVybiBudWxsO1xuICBpZiAoL25vdCBkaXNjbG9zZWQvaS50ZXN0KHRleHQpKSByZXR1cm4gbnVsbDtcbiAgY29uc3QgbnVtcyA9IHRleHQubWF0Y2goL1xcZCsoPzpcXC5cXGQrKT8vZyk7XG4gIGlmICghbnVtcz8ubGVuZ3RoKSByZXR1cm4gbnVsbDtcbiAgY29uc3Qgc2NhbGUgPSAvY3J8Y3JvcmUvaS50ZXN0KHRleHQpID8gMTAwIDogMTtcbiAgY29uc3QgYSA9IE51bWJlcihudW1zWzBdKSAqIHNjYWxlO1xuICBjb25zdCBiID0gbnVtc1sxXSAhPT0gdW5kZWZpbmVkID8gTnVtYmVyKG51bXNbMV0pICogc2NhbGUgOiBhO1xuICByZXR1cm4geyBtaW46IGEsIG1heDogYiB9O1xufVxuXG4vKipcbiAqIE5hdWtyaSBwcmVmaXhlcyB0aGUgd29yayBtb2RlIG9udG8gdGhlIGxvY2F0aW9uIHN0cmluZzpcbiAqICAgXCJIeWJyaWQgLSBIeWRlcmFiYWQsIFB1bmUsIEJlbmdhbHVydVwiIC0+IEh5YnJpZCArIDMgbG9jYXRpb25zXG4gKiAgIFwiQmVuZ2FsdXJ1XCIgICAgICAgICAgICAgICAgICAgICAgICAgICAtPiBubyBtb2RlICsgMSBsb2NhdGlvblxuICovXG5leHBvcnQgZnVuY3Rpb24gcGFyc2VMb2NhdGlvbih0ZXh0OiBzdHJpbmcgfCBudWxsKTogeyB3b3JrTW9kZTogSm9iQ2FyZFsnd29ya01vZGUnXTsgbG9jYXRpb25zOiBzdHJpbmdbXSB9IHtcbiAgaWYgKCF0ZXh0KSByZXR1cm4geyB3b3JrTW9kZTogbnVsbCwgbG9jYXRpb25zOiBbXSB9O1xuICBsZXQgcmVzdCA9IHRleHQ7XG4gIGxldCB3b3JrTW9kZTogSm9iQ2FyZFsnd29ya01vZGUnXSA9IG51bGw7XG5cbiAgY29uc3QgZGFzaCA9IHRleHQuaW5kZXhPZignIC0gJyk7XG4gIGlmIChkYXNoID4gLTEpIHtcbiAgICBjb25zdCBoZWFkID0gdGV4dC5zbGljZSgwLCBkYXNoKS50cmltKCk7XG4gICAgY29uc3QgaGl0ID0gV09SS19NT0RFUy5maW5kKChtKSA9PiBtLnRvTG93ZXJDYXNlKCkgPT09IGhlYWQudG9Mb3dlckNhc2UoKSk7XG4gICAgaWYgKGhpdCkge1xuICAgICAgd29ya01vZGUgPSBoaXQgPT09ICdPbnNpdGUnIHx8IGhpdCA9PT0gJ1dvcmsgZnJvbSBvZmZpY2UnID8gJ09uLXNpdGUnIDogKGhpdCBhcyBKb2JDYXJkWyd3b3JrTW9kZSddKTtcbiAgICAgIHJlc3QgPSB0ZXh0LnNsaWNlKGRhc2ggKyAzKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgbG9jYXRpb25zID0gcmVzdFxuICAgIC5zcGxpdCgvWywvXS8pXG4gICAgLm1hcCgocykgPT4gcy50cmltKCkpXG4gICAgLmZpbHRlcigocykgPT4gcy5sZW5ndGggPiAwICYmICEvXlxcKC4qXFwpJC8udGVzdChzKSk7XG4gIHJldHVybiB7IHdvcmtNb2RlLCBsb2NhdGlvbnMgfTtcbn1cblxuLyoqIE5hdWtyaSdzIGNhcmQgdGVhc2VyIGlzIGhhcmQtdHJ1bmNhdGVkOyBkcm9wIHRoZSB0cmFpbGluZyBlbGxpcHNpcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjbGVhblRlYXNlcih0ZXh0OiBzdHJpbmcgfCBudWxsKTogc3RyaW5nIHwgbnVsbCB7XG4gIGlmICghdGV4dCkgcmV0dXJuIG51bGw7XG4gIGNvbnN0IHQgPSB0ZXh0LnJlcGxhY2UoL1xccysvZywgJyAnKS5yZXBsYWNlKC9cXHMqXFwuezIsfVxccyokLywgJycpLnJlcGxhY2UoL1xccypcdTIwMjZcXHMqJC8sICcnKS50cmltKCk7XG4gIHJldHVybiB0IHx8IG51bGw7XG59XG5cbi8vIC0tLSBjYXJkIGV4dHJhY3Rpb24gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tXG5cbi8qKlxuICogUmVhZCBvbmUgc2VhcmNoLXJlc3VsdCBjYXJkLiBUaHJvd3Mgb25seSB3aGVuIHRoZSBqb2IgaWQgaXMgbWlzc2luZywgc2luY2VcbiAqIHdpdGhvdXQgaXQgd2UgY2Fubm90IGNhY2hlIG9yIGFuY2hvciBhIHZlcmRpY3QuIEV2ZXJ5IG90aGVyIGZpZWxkIGlzXG4gKiBvcHRpb25hbDogY29uc3VsdGFuY3kgbGlzdGluZ3Mgb21pdCB0aGUgcmF0aW5nIGFuZCB0aGUgY29tcGFueSBocmVmLCBhbmRcbiAqIG1vc3QgbGlzdGluZ3Mgb21pdCBzYWxhcnkuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBleHRyYWN0Q2FyZChlbDogRWxlbWVudCk6IEpvYkNhcmQge1xuICBjb25zdCBqb2JJZCA9IGVsLmdldEF0dHJpYnV0ZSgnZGF0YS1qb2ItaWQnKTtcbiAgaWYgKCFqb2JJZCkgdGhyb3cgbmV3IEVycm9yKCdleHRyYWN0Q2FyZDogZWxlbWVudCBoYXMgbm8gZGF0YS1qb2ItaWQnKTtcblxuICBjb25zdCB0aXRsZUVsID0gZWwucXVlcnlTZWxlY3RvcihTRUwudGl0bGUpO1xuICBjb25zdCBleHBlcmllbmNlVGV4dCA9IHRpdGxlT3JUZXh0KGVsLCBTRUwuZXhwZXJpZW5jZSk7XG4gIGNvbnN0IHNhbGFyeVRleHQgPSB0aXRsZU9yVGV4dChlbCwgU0VMLnNhbGFyeSk7XG4gIGNvbnN0IGxvY2F0aW9uVGV4dCA9IHRpdGxlT3JUZXh0KGVsLCBTRUwubG9jYXRpb24pO1xuICBjb25zdCB7IHdvcmtNb2RlLCBsb2NhdGlvbnMgfSA9IHBhcnNlTG9jYXRpb24obG9jYXRpb25UZXh0KTtcblxuICBjb25zdCBwb3N0ZWRCeVJhdyA9IHRpdGxlT3JUZXh0KGVsLCBTRUwucG9zdGVkQnkpO1xuXG4gIHJldHVybiB7XG4gICAgam9iSWQsXG4gICAgdGl0bGU6IHRpdGxlRWw/LmdldEF0dHJpYnV0ZSgndGl0bGUnKT8udHJpbSgpIHx8IHR4dChlbCwgU0VMLnRpdGxlKSB8fCAnJyxcbiAgICB1cmw6IHRpdGxlRWw/LmdldEF0dHJpYnV0ZSgnaHJlZicpID8/ICcnLFxuICAgIGNvbXBhbnk6IHRpdGxlT3JUZXh0KGVsLCBTRUwuY29tcGFueSkgPz8gJycsXG4gICAgLy8gXCJQb3N0ZWQgYnkgQ2FyZWVybmV0XCIgLT4gXCJDYXJlZXJuZXRcIlxuICAgIHBvc3RlZEJ5OiBwb3N0ZWRCeVJhdyA/IHBvc3RlZEJ5UmF3LnJlcGxhY2UoL15wb3N0ZWQgYnlcXHMqL2ksICcnKS50cmltKCkgfHwgbnVsbCA6IG51bGwsXG4gICAgY29tcGFueVJhdGluZzogbnVtKHR4dChlbCwgU0VMLnJhdGluZykpLFxuICAgIHJldmlld0NvdW50OiBudW0odHh0KGVsLCBTRUwucmV2aWV3cykpLFxuICAgIGV4cGVyaWVuY2VUZXh0LFxuICAgIGV4cGVyaWVuY2VZZWFyczogcGFyc2VFeHBlcmllbmNlKGV4cGVyaWVuY2VUZXh0KSxcbiAgICBzYWxhcnlUZXh0LFxuICAgIHNhbGFyeUxwYTogcGFyc2VTYWxhcnlMcGEoc2FsYXJ5VGV4dCksXG4gICAgd29ya01vZGUsXG4gICAgbG9jYXRpb25zLFxuICAgIHNraWxsVGFnczogWy4uLmVsLnF1ZXJ5U2VsZWN0b3JBbGwoU0VMLnRhZ3MpXVxuICAgICAgLm1hcCgobikgPT4gKG4udGV4dENvbnRlbnQgPz8gJycpLnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKCkpXG4gICAgICAuZmlsdGVyKEJvb2xlYW4pLFxuICAgIHRlYXNlcjogY2xlYW5UZWFzZXIodHh0KGVsLCBTRUwudGVhc2VyKSksXG4gICAgcG9zdGVkQWdvOiB0eHQoZWwsIFNFTC5wb3N0ZWRBZ28pLFxuICB9O1xufVxuXG4vKiogUHVsbCB0aGUgbnVtZXJpYyBqb2IgaWQgb3V0IG9mIGEgTmF1a3JpIGRldGFpbCBVUkwgKGl0IGlzIHRoZSBsYXN0IHNlZ21lbnQpLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGpvYklkRnJvbVVybCh1cmw6IHN0cmluZyk6IHN0cmluZyB8IG51bGwge1xuICBjb25zdCBtID0gdXJsLm1hdGNoKC8tKFxcZHs2LH0pKD86XFw/fCN8JCkvKTtcbiAgcmV0dXJuIG0/LlsxXSA/PyBudWxsO1xufVxuXG4vLyAtLS0gZGV0YWlsIGV4dHJhY3Rpb24gLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG4vKiogVHVybiBibG9jay1sZXZlbCBtYXJrdXAgaW50byBuZXdsaW5lcyBzbyB0aGUgSkQga2VlcHMgaXRzIHBhcmFncmFwaGluZy4gKi9cbmZ1bmN0aW9uIGJsb2NrVGV4dChlbDogRWxlbWVudCk6IHN0cmluZyB7XG4gIGNvbnN0IGh0bWwgPSBlbC5pbm5lckhUTUxcbiAgICAucmVwbGFjZSgvPFxccypiclxccypcXC8/XFxzKj4vZ2ksICdcXG4nKVxuICAgIC5yZXBsYWNlKC88XFwvXFxzKihwfGRpdnxsaXx0cnxoWzEtNl0pXFxzKj4vZ2ksICdcXG4nKVxuICAgIC5yZXBsYWNlKC88XFxzKmxpW14+XSo+L2dpLCAnXHUyMDIyICcpO1xuICBjb25zdCBkb2MgPSBlbC5vd25lckRvY3VtZW50O1xuICBjb25zdCBzY3JhdGNoID0gZG9jLmNyZWF0ZUVsZW1lbnQoJ2RpdicpO1xuICBzY3JhdGNoLmlubmVySFRNTCA9IGh0bWw7XG4gIHJldHVybiAoc2NyYXRjaC50ZXh0Q29udGVudCA/PyAnJylcbiAgICAucmVwbGFjZSgvWyBcXHRcdTAwQTBdKy9nLCAnICcpXG4gICAgLnJlcGxhY2UoL1xcbnszLH0vZywgJ1xcblxcbicpXG4gICAgLnNwbGl0KCdcXG4nKVxuICAgIC5tYXAoKGwpID0+IGwudHJpbSgpKVxuICAgIC5qb2luKCdcXG4nKVxuICAgIC50cmltKCk7XG59XG5cbi8qKlxuICogUmVhZCBhIHJlbmRlcmVkIGpvYiBkZXRhaWwgcGFnZS4gT25seSB3b3JrcyBvbiBhIHJlYWwsIGh5ZHJhdGVkIHBhZ2U6XG4gKiBmZXRjaGluZyB0aGUgVVJMIHJldHVybnMgYW4gZW1wdHkgU1BBIHNoZWxsLCBiZWNhdXNlIHRoZSBKRCBhcnJpdmVzIHZpYVxuICogTmF1a3JpJ3Mgb3duIHJlQ0FQVENIQS1nYXRlZCBBUEkgYWZ0ZXIgaHlkcmF0aW9uLiBXZSBsZXQgTmF1a3JpJ3MgcGFnZSBkb1xuICogdGhhdCBpdHNlbGYgYW5kIHJlYWQgdGhlIHJlc3VsdC4gU2VlIFBMQU4ubWQgXHUwMEE3MS4zIGFuZCBcdTAwQTc4LlxuICovXG5leHBvcnQgZnVuY3Rpb24gZXh0cmFjdERldGFpbChyb290OiBQYXJlbnROb2RlLCB1cmw6IHN0cmluZyk6IEpvYkRldGFpbCB8IG51bGwge1xuICBjb25zdCBkZXNjRWwgPSByb290LnF1ZXJ5U2VsZWN0b3IoREVUQUlMX1NFTC5kZXNjcmlwdGlvbik7XG4gIGlmICghZGVzY0VsKSByZXR1cm4gbnVsbDsgLy8gbm90IGh5ZHJhdGVkIHlldFxuICBjb25zdCBkZXNjcmlwdGlvbiA9IGJsb2NrVGV4dChkZXNjRWwpO1xuICBpZiAoZGVzY3JpcHRpb24ubGVuZ3RoIDwgNTApIHJldHVybiBudWxsOyAvLyBzdGlsbCByZW5kZXJpbmdcblxuICBjb25zdCBtZXRhOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge307XG4gIGNvbnN0IGNvbnRhaW5lciA9IHJvb3QucXVlcnlTZWxlY3RvcihERVRBSUxfU0VMLm90aGVyRGV0YWlscyk7XG4gIGlmIChjb250YWluZXIpIHtcbiAgICBmb3IgKGNvbnN0IHJvdyBvZiBjb250YWluZXIucXVlcnlTZWxlY3RvckFsbChERVRBSUxfU0VMLmRldGFpbFJvdykpIHtcbiAgICAgIGNvbnN0IHJhdyA9IChyb3cudGV4dENvbnRlbnQgPz8gJycpLnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKCk7XG4gICAgICBjb25zdCBpID0gcmF3LmluZGV4T2YoJzonKTtcbiAgICAgIGlmIChpID4gMCkge1xuICAgICAgICBjb25zdCBrID0gcmF3LnNsaWNlKDAsIGkpLnRyaW0oKTtcbiAgICAgICAgY29uc3QgdiA9IHJhdy5zbGljZShpICsgMSkudHJpbSgpO1xuICAgICAgICBpZiAoayAmJiB2KSBtZXRhW2tdID0gdjtcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICBjb25zdCBza2lsbHMgPSBbLi4ucm9vdC5xdWVyeVNlbGVjdG9yQWxsKERFVEFJTF9TRUwua2V5U2tpbGxzKV1cbiAgICAubWFwKChuKSA9PiAobi50ZXh0Q29udGVudCA/PyAnJykucmVwbGFjZSgvXFxzKy9nLCAnICcpLnRyaW0oKSlcbiAgICAuZmlsdGVyKChzKSA9PiBzLmxlbmd0aCA+IDAgJiYgcy5sZW5ndGggPCA2MCk7XG5cbiAgcmV0dXJuIHtcbiAgICBqb2JJZDogam9iSWRGcm9tVXJsKHVybCkgPz8gJycsXG4gICAgdXJsLFxuICAgIHRpdGxlOiB0eHQocm9vdCwgREVUQUlMX1NFTC50aXRsZSksXG4gICAgY29tcGFueTogdHh0KHJvb3QsIERFVEFJTF9TRUwuY29tcGFueSksXG4gICAgZXhwZXJpZW5jZVRleHQ6IHR4dChyb290LCBERVRBSUxfU0VMLmV4cGVyaWVuY2UpLFxuICAgIHNhbGFyeVRleHQ6IHR4dChyb290LCBERVRBSUxfU0VMLnNhbGFyeSksXG4gICAgbG9jYXRpb25UZXh0OiB0eHQocm9vdCwgREVUQUlMX1NFTC5sb2NhdGlvbiksXG4gICAgZGVzY3JpcHRpb24sXG4gICAga2V5U2tpbGxzOiBbLi4ubmV3IFNldChza2lsbHMpXSxcbiAgICBtZXRhLFxuICB9O1xufVxuIiwgImltcG9ydCB0eXBlIHsgQ29sb3VyLCBEZWVwQW5hbHlzaXMsIEpvYkNhcmQsIFNldHRpbmdzLCBWZXJkaWN0IH0gZnJvbSAnLi4vc2hhcmVkL3R5cGVzLnRzJztcbmltcG9ydCB7IGV4dHJhY3RDYXJkLCBTRUwgfSBmcm9tICcuL2V4dHJhY3QudHMnO1xuXG4vLyAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cbi8vIFNlYXJjaC1yZXN1bHRzIHBhZ2UuIE9ic2VydmVzIGNhcmRzLCBhc2tzIHRoZSB3b3JrZXIgdG8gc2NvcmUgdGhlbSwgcGFpbnRzXG4vLyB0aGUgcmVzdWx0LiBIb2xkcyBubyBBUEkga2V5OiBldmVyeXRoaW5nIGdvZXMgb3ZlciBjaHJvbWUucnVudGltZS5cbi8vIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLVxuXG50eXBlIFN0YXRlID0gJ3BlbmRpbmcnIHwgVmVyZGljdDtcblxuY29uc3Qgc3RhdGVzID0gbmV3IE1hcDxzdHJpbmcsIFN0YXRlPigpO1xubGV0IHNldHRpbmdzOiBTZXR0aW5ncyB8IG51bGwgPSBudWxsO1xuXG5jb25zdCBzZW5kID0gPFQsPihtc2c6IHVua25vd24pOiBQcm9taXNlPFQ+ID0+IGNocm9tZS5ydW50aW1lLnNlbmRNZXNzYWdlKG1zZykgYXMgUHJvbWlzZTxUPjtcblxuLy8gLS0tIHBhaW50aW5nIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuY29uc3QgQ09MT1VSX0NMQVNTRVMgPSBbJ25qdi1ncmVlbicsICduanYtb3JhbmdlJywgJ25qdi1yZWQnLCAnbmp2LWdyZXknLCAnbmp2LXBlbmRpbmcnXTtcblxuZnVuY3Rpb24gcGFpbnQoZWw6IEhUTUxFbGVtZW50LCBzdGF0ZTogU3RhdGUpOiB2b2lkIHtcbiAgZWwuY2xhc3NMaXN0LnJlbW92ZSguLi5DT0xPVVJfQ0xBU1NFUyk7XG4gIGVsLmNsYXNzTGlzdC5hZGQoJ25qdi1jYXJkJyk7XG5cbiAgaWYgKHN0YXRlID09PSAncGVuZGluZycpIHtcbiAgICBlbC5jbGFzc0xpc3QuYWRkKCduanYtcGVuZGluZycpO1xuICAgIHNldEJhZGdlKGVsLCAnXHUyMDI2JywgJ1Njb3JpbmdcdTIwMjYnLCAnZ3JleScpO1xuICAgIHJldHVybjtcbiAgfVxuXG4gIGNvbnN0IGNvbG91cjogQ29sb3VyID0gc3RhdGUuY29sb3VyO1xuICBlbC5jbGFzc0xpc3QuYWRkKGBuanYtJHtjb2xvdXJ9YCk7XG4gIGVsLmNsYXNzTGlzdC50b2dnbGUoJ25qdi1mYWRlJywgY29sb3VyID09PSAncmVkJyAmJiBzZXR0aW5ncz8uZmFkZVJlZCAhPT0gZmFsc2UpO1xuICBlbC5jbGFzc0xpc3QudG9nZ2xlKCduanYtaGlkZGVuJywgY29sb3VyID09PSAncmVkJyAmJiBzZXR0aW5ncz8uaGlkZVJlZCA9PT0gdHJ1ZSk7XG5cbiAgY29uc3QgbGFiZWwgPVxuICAgIHN0YXRlLmZpdFNjb3JlICE9IG51bGxcbiAgICAgID8gYCR7c3RhdGUuZml0U2NvcmUudG9GaXhlZCgxKX0ke3N0YXRlLnNlbmlvcml0eSA/IGAgXHUwMEI3ICR7c3RhdGUuc2VuaW9yaXR5fWAgOiAnJ31gXG4gICAgICA6ICc/JztcbiAgc2V0QmFkZ2UoZWwsIGxhYmVsLCBzdGF0ZS5yZWFzb24sIGNvbG91cik7XG59XG5cbmZ1bmN0aW9uIHNldEJhZGdlKGVsOiBIVE1MRWxlbWVudCwgbGFiZWw6IHN0cmluZywgdG9vbHRpcDogc3RyaW5nLCBjb2xvdXI6IENvbG91cik6IHZvaWQge1xuICBsZXQgYmFkZ2UgPSBlbC5xdWVyeVNlbGVjdG9yPEhUTUxCdXR0b25FbGVtZW50PignLm5qdi1iYWRnZScpO1xuICBpZiAoIWJhZGdlKSB7XG4gICAgYmFkZ2UgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdidXR0b24nKTtcbiAgICBiYWRnZS5jbGFzc05hbWUgPSAnbmp2LWJhZGdlJztcbiAgICBiYWRnZS50eXBlID0gJ2J1dHRvbic7XG4gICAgYmFkZ2UuYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoZXYpID0+IHtcbiAgICAgIGV2LnByZXZlbnREZWZhdWx0KCk7XG4gICAgICBldi5zdG9wUHJvcGFnYXRpb24oKTtcbiAgICAgIHZvaWQgb3BlblBhbmVsKGVsKTtcbiAgICB9KTtcbiAgICBlbC5hcHBlbmRDaGlsZChiYWRnZSk7XG4gIH1cbiAgYmFkZ2UuZGF0YXNldC5jb2xvdXIgPSBjb2xvdXI7XG4gIGJhZGdlLnRleHRDb250ZW50ID0gbGFiZWw7XG4gIGJhZGdlLnRpdGxlID0gYCR7dG9vbHRpcH1cXG5cXG5DbGljayBmb3IgYSBmdWxsLWRlc2NyaXB0aW9uIGFuYWx5c2lzYDtcbn1cblxuLy8gLS0tIFRpZXIgMiBwYW5lbCAtLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuZnVuY3Rpb24gZXNjKHM6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IGQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgZC50ZXh0Q29udGVudCA9IHM7XG4gIHJldHVybiBkLmlubmVySFRNTDtcbn1cblxuY29uc3QgY2hpcHMgPSAoaXRlbXM6IHN0cmluZ1tdKSA9PlxuICBpdGVtcy5sZW5ndGggPyBpdGVtcy5tYXAoKHMpID0+IGA8c3BhbiBjbGFzcz1cIm5qdi1jaGlwXCI+JHtlc2Mocyl9PC9zcGFuPmApLmpvaW4oJycpIDogJzxlbT5ub25lPC9lbT4nO1xuXG5hc3luYyBmdW5jdGlvbiBvcGVuUGFuZWwoY2FyZDogSFRNTEVsZW1lbnQpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgZXhpc3RpbmcgPSBjYXJkLnF1ZXJ5U2VsZWN0b3IoJy5uanYtcGFuZWwnKTtcbiAgaWYgKGV4aXN0aW5nKSB7XG4gICAgZXhpc3RpbmcucmVtb3ZlKCk7XG4gICAgcmV0dXJuOyAvLyBjbGljayBhZ2FpbiB0byBjb2xsYXBzZVxuICB9XG5cbiAgY29uc3QgcGFuZWwgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdkaXYnKTtcbiAgcGFuZWwuY2xhc3NOYW1lID0gJ25qdi1wYW5lbCc7XG4gIHBhbmVsLmlubmVySFRNTCA9ICc8ZGl2IGNsYXNzPVwibmp2LXBhbmVsLWxvYWRpbmdcIj5PcGVuaW5nIHRoZSBqb2IgcGFnZSBhbmQgcmVhZGluZyB0aGUgZnVsbCBkZXNjcmlwdGlvblx1MjAyNjwvZGl2Pic7XG4gIGNhcmQuYXBwZW5kQ2hpbGQocGFuZWwpO1xuXG4gIGxldCBqb2I6IEpvYkNhcmQ7XG4gIHRyeSB7XG4gICAgam9iID0gZXh0cmFjdENhcmQoY2FyZCk7XG4gIH0gY2F0Y2gge1xuICAgIHBhbmVsLmlubmVySFRNTCA9ICc8ZGl2IGNsYXNzPVwibmp2LXBhbmVsLWVycm9yXCI+Q291bGQgbm90IHJlYWQgdGhpcyBjYXJkLjwvZGl2Pic7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgcmVzID0gYXdhaXQgc2VuZDx7IG9rOiBib29sZWFuOyBhbmFseXNpcz86IERlZXBBbmFseXNpczsgZXJyb3I/OiBzdHJpbmcgfT4oeyB0eXBlOiAnREVFUCcsIGpvYiB9KTtcblxuICBpZiAoIXJlcz8ub2sgfHwgIXJlcy5hbmFseXNpcykge1xuICAgIHBhbmVsLmlubmVySFRNTCA9IGA8ZGl2IGNsYXNzPVwibmp2LXBhbmVsLWVycm9yXCI+JHtlc2MocmVzPy5lcnJvciA/PyAnQW5hbHlzaXMgZmFpbGVkJyl9PC9kaXY+YDtcbiAgICByZXR1cm47XG4gIH1cblxuICBjb25zdCBhID0gcmVzLmFuYWx5c2lzO1xuICBwYW5lbC5pbm5lckhUTUwgPSBgXG4gICAgPGRpdiBjbGFzcz1cIm5qdi1wYW5lbC12ZXJkaWN0XCI+JHtlc2MoYS52ZXJkaWN0TGluZSl9PC9kaXY+XG4gICAgPGRpdiBjbGFzcz1cIm5qdi1wYW5lbC1ncmlkXCI+XG4gICAgICA8ZGl2PjxoND5Zb3UgaGF2ZTwvaDQ+PGRpdiBjbGFzcz1cIm5qdi1jaGlwcyBuanYtaGF2ZVwiPiR7Y2hpcHMoYS5tYXRjaGVkU2tpbGxzKX08L2Rpdj48L2Rpdj5cbiAgICAgIDxkaXY+PGg0PllvdSBsYWNrPC9oND48ZGl2IGNsYXNzPVwibmp2LWNoaXBzIG5qdi1sYWNrXCI+JHtjaGlwcyhhLm1pc3NpbmdTa2lsbHMpfTwvZGl2PjwvZGl2PlxuICAgIDwvZGl2PlxuICAgICR7YS5zZW5pb3JpdHlSZWFkID8gYDxwIGNsYXNzPVwibmp2LXBhbmVsLW5vdGVcIj4ke2VzYyhhLnNlbmlvcml0eVJlYWQpfTwvcD5gIDogJyd9XG4gICAgJHthLmVtcGhhc2lzZS5sZW5ndGggPyBgPGg0PkxlYWQgd2l0aDwvaDQ+PHVsIGNsYXNzPVwibmp2LXBhbmVsLWxpc3RcIj4ke1xuICAgICAgYS5lbXBoYXNpc2UubWFwKChlKSA9PiBgPGxpPiR7ZXNjKGUpfTwvbGk+YCkuam9pbignJyl9PC91bD5gIDogJyd9XG4gICAgJHthLmNvdmVyTGluZSA/IGA8aDQ+T3BlbmluZyBsaW5lPC9oND48YmxvY2txdW90ZSBjbGFzcz1cIm5qdi1wYW5lbC1xdW90ZVwiPiR7ZXNjKGEuY292ZXJMaW5lKX08L2Jsb2NrcXVvdGU+YCA6ICcnfVxuICAgIDxkaXYgY2xhc3M9XCJuanYtcGFuZWwtZm9vdFwiPkZ1bGwgZGVzY3JpcHRpb24gcmVhZCBcdTAwQjcgJHtcbiAgICAgIGEuY29zdFVzZCA/IGAkJHthLmNvc3RVc2QudG9GaXhlZCg0KX1gIDogJ2NhY2hlZCd9PC9kaXY+YDtcbn1cblxuLy8gLS0tIG9ic2VydmF0aW9uIC0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS1cblxuY29uc3QgaW8gPSBuZXcgSW50ZXJzZWN0aW9uT2JzZXJ2ZXIoXG4gIChlbnRyaWVzKSA9PiB7XG4gICAgZm9yIChjb25zdCBlIG9mIGVudHJpZXMpIHtcbiAgICAgIGNvbnN0IGVsID0gZS50YXJnZXQgYXMgSFRNTEVsZW1lbnQ7XG4gICAgICBjb25zdCBqb2JJZCA9IGVsLmRhdGFzZXRbJ2pvYklkJ107XG4gICAgICBpZiAoIWpvYklkKSBjb250aW51ZTtcblxuICAgICAgaWYgKCFlLmlzSW50ZXJzZWN0aW5nKSB7XG4gICAgICAgIC8vIFN0aWxsIHF1ZXVlZCBhbmQgbm93IG9mZiBzY3JlZW4/IERyb3AgaXQgcmF0aGVyIHRoYW4gcGF5IGZvciBpdC5cbiAgICAgICAgaWYgKHN0YXRlcy5nZXQoam9iSWQpID09PSAncGVuZGluZycpIHtcbiAgICAgICAgICB2b2lkIGNocm9tZS5ydW50aW1lLnNlbmRNZXNzYWdlKHsgdHlwZTogJ1NDT1JFX0NBTkNFTCcsIGpvYklkIH0pO1xuICAgICAgICAgIHN0YXRlcy5kZWxldGUoam9iSWQpO1xuICAgICAgICAgIGVsLmNsYXNzTGlzdC5yZW1vdmUoJ25qdi1wZW5kaW5nJyk7XG4gICAgICAgIH1cbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGtub3duID0gc3RhdGVzLmdldChqb2JJZCk7XG4gICAgICBpZiAoa25vd24pIHtcbiAgICAgICAgaWYgKGtub3duICE9PSAncGVuZGluZycpIHBhaW50KGVsLCBrbm93bik7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuXG4gICAgICBzdGF0ZXMuc2V0KGpvYklkLCAncGVuZGluZycpO1xuICAgICAgcGFpbnQoZWwsICdwZW5kaW5nJyk7XG5cbiAgICAgIGxldCBqb2I6IEpvYkNhcmQ7XG4gICAgICB0cnkge1xuICAgICAgICBqb2IgPSBleHRyYWN0Q2FyZChlbCk7XG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgc3RhdGVzLmRlbGV0ZShqb2JJZCk7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuXG4gICAgICBzZW5kPFZlcmRpY3Q+KHsgdHlwZTogJ1NDT1JFJywgam9iIH0pXG4gICAgICAgIC50aGVuKCh2KSA9PiB7XG4gICAgICAgICAgaWYgKCF2KSByZXR1cm47XG4gICAgICAgICAgc3RhdGVzLnNldChqb2JJZCwgdik7XG4gICAgICAgICAgLy8gVGhlIG5vZGUgbWF5IGhhdmUgYmVlbiByZWN5Y2xlZCBieSBOYXVrcmkncyByb3V0ZXIgbWVhbndoaWxlLlxuICAgICAgICAgIGlmIChlbC5kYXRhc2V0Wydqb2JJZCddID09PSBqb2JJZCkgcGFpbnQoZWwsIHYpO1xuICAgICAgICB9KVxuICAgICAgICAuY2F0Y2goKCkgPT4gc3RhdGVzLmRlbGV0ZShqb2JJZCkpO1xuICAgIH1cbiAgfSxcbiAgLy8gU2NvcmUgYSBsaXR0bGUgYmVmb3JlIHRoZSBjYXJkIGlzIGFjdHVhbGx5IG9uIHNjcmVlbiwgc28gdGhlIGNvbG91ciBpc1xuICAvLyBhbHJlYWR5IHRoZXJlIGJ5IHRoZSB0aW1lIGl0IGFycml2ZXMuXG4gIHsgcm9vdE1hcmdpbjogJzQwMHB4IDBweCcsIHRocmVzaG9sZDogMCB9LFxuKTtcblxuZnVuY3Rpb24gYXR0YWNoQWxsKCk6IHZvaWQge1xuICBmb3IgKGNvbnN0IGVsIG9mIGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEVsZW1lbnQ+KFNFTC5jYXJkKSkge1xuICAgIGNvbnN0IGpvYklkID0gZWwuZGF0YXNldFsnam9iSWQnXTtcbiAgICBpZiAoIWpvYklkKSBjb250aW51ZTtcbiAgICAvLyBOYXVrcmkncyBjbGllbnQtc2lkZSByb3V0ZXIgcmVjeWNsZXMgY2FyZCBub2RlcyBmb3IgZGlmZmVyZW50IGpvYnMsIHNvXG4gICAgLy8gYmluZCBhZ2FpbnN0IHRoZSBqb2IgaWQgcmF0aGVyIHRoYW4gYSBwbGFpbiBcInNlZW5cIiBmbGFnLlxuICAgIGlmIChlbC5kYXRhc2V0WyduanZGb3InXSA9PT0gam9iSWQpIGNvbnRpbnVlO1xuICAgIGlmIChlbC5kYXRhc2V0WyduanZGb3InXSkge1xuICAgICAgZWwuY2xhc3NMaXN0LnJlbW92ZSguLi5DT0xPVVJfQ0xBU1NFUywgJ25qdi1mYWRlJywgJ25qdi1oaWRkZW4nKTtcbiAgICAgIGVsLnF1ZXJ5U2VsZWN0b3IoJy5uanYtYmFkZ2UnKT8ucmVtb3ZlKCk7XG4gICAgICBlbC5xdWVyeVNlbGVjdG9yKCcubmp2LXBhbmVsJyk/LnJlbW92ZSgpO1xuICAgIH1cbiAgICBlbC5kYXRhc2V0WyduanZGb3InXSA9IGpvYklkO1xuICAgIGlvLm9ic2VydmUoZWwpO1xuICB9XG59XG5cbmxldCByZXNjYW5UaW1lcjogbnVtYmVyIHwgdW5kZWZpbmVkO1xuZnVuY3Rpb24gc2NoZWR1bGVSZXNjYW4oKTogdm9pZCB7XG4gIGNsZWFyVGltZW91dChyZXNjYW5UaW1lcik7XG4gIHJlc2NhblRpbWVyID0gc2V0VGltZW91dChhdHRhY2hBbGwsIDE1MCkgYXMgdW5rbm93biBhcyBudW1iZXI7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIGJvb3QoKTogUHJvbWlzZTx2b2lkPiB7XG4gIHNldHRpbmdzID0gYXdhaXQgc2VuZDxTZXR0aW5ncz4oeyB0eXBlOiAnR0VUX1NFVFRJTkdTJyB9KS5jYXRjaCgoKSA9PiBudWxsKTtcbiAgaWYgKHNldHRpbmdzICYmICFzZXR0aW5ncy5lbmFibGVkKSByZXR1cm47XG5cbiAgYXR0YWNoQWxsKCk7XG4gIG5ldyBNdXRhdGlvbk9ic2VydmVyKHNjaGVkdWxlUmVzY2FuKS5vYnNlcnZlKGRvY3VtZW50LmJvZHksIHsgY2hpbGRMaXN0OiB0cnVlLCBzdWJ0cmVlOiB0cnVlIH0pO1xuXG4gIC8vIFJlLXJlYWQgc2V0dGluZ3Mgd2hlbiB0aGV5IGNoYW5nZSwgc28gdG9nZ2xpbmcgZnJvbSB0aGUgcG9wdXAgaXMgbGl2ZS5cbiAgY2hyb21lLnN0b3JhZ2Uub25DaGFuZ2VkLmFkZExpc3RlbmVyKChjaGFuZ2VzLCBhcmVhKSA9PiB7XG4gICAgaWYgKGFyZWEgIT09ICdsb2NhbCcgfHwgIWNoYW5nZXNbJ3NldHRpbmdzJ10pIHJldHVybjtcbiAgICBzZXR0aW5ncyA9IGNoYW5nZXNbJ3NldHRpbmdzJ10ubmV3VmFsdWUgYXMgU2V0dGluZ3M7XG4gICAgZm9yIChjb25zdCBlbCBvZiBkb2N1bWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxFbGVtZW50PihTRUwuY2FyZCkpIHtcbiAgICAgIGNvbnN0IGlkID0gZWwuZGF0YXNldFsnam9iSWQnXTtcbiAgICAgIGNvbnN0IHN0ID0gaWQgPyBzdGF0ZXMuZ2V0KGlkKSA6IHVuZGVmaW5lZDtcbiAgICAgIGlmIChzdCAmJiBzdCAhPT0gJ3BlbmRpbmcnKSBwYWludChlbCwgc3QpO1xuICAgIH1cbiAgfSk7XG59XG5cbnZvaWQgYm9vdCgpO1xuIl0sCiAgIm1hcHBpbmdzIjogIjs7QUFpQk8sTUFBTSxNQUFNO0FBQUE7QUFBQSxJQUVqQixNQUFNO0FBQUEsSUFDTixPQUFPO0FBQUEsSUFDUCxTQUFTO0FBQUEsSUFDVCxVQUFVO0FBQUEsSUFDVixRQUFRO0FBQUEsSUFDUixTQUFTO0FBQUEsSUFDVCxZQUFZO0FBQUEsSUFDWixRQUFRO0FBQUEsSUFDUixVQUFVO0FBQUEsSUFDVixRQUFRO0FBQUEsSUFDUixNQUFNO0FBQUEsSUFDTixXQUFXO0FBQUEsRUFDYjtBQWVBLE1BQU0sYUFBYSxDQUFDLFVBQVUsVUFBVSxXQUFXLFVBQVUsa0JBQWtCO0FBTS9FLFdBQVMsSUFBSSxNQUFrQixLQUE0QjtBQUN6RCxVQUFNLEtBQUssS0FBSyxjQUFjLEdBQUc7QUFDakMsUUFBSSxDQUFDLEdBQUksUUFBTztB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

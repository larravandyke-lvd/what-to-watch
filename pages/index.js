import { useEffect, useState, useRef } from "react";
import {
  collection, onSnapshot, addDoc, updateDoc, deleteDoc, doc, getDoc, setDoc, arrayUnion, arrayRemove,
} from "firebase/firestore";
import { ref, uploadString, getDownloadURL } from "firebase/storage";
import { db, storage } from "../lib/firebase";

const EMPTY_FORM = {
  title: "", type: "TV Show", year: "", service: "", genres: "", cast: "",
  rtScore: "", rtLink: "", episode: "", notes: "", description: "", watchLink: "",
};

// Mixed-up order that holds still until the page is reloaded.
const shuffleRank = (id, seed) => {
  let h = 2166136261;
  for (const c of seed + id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};

// Sports is split into "Sports - Football" and "Sports - Others".
const mergeSports = (genres) => {
  const football = genres.includes("Sports - Football");
  const plain = (g) => g === "Sport" || g === "Sports";
  return [...new Set(genres.filter((g) => !(football && plain(g))).map((g) => (plain(g) ? "Sports - Others" : g)))];
};

export default function Home() {
  const [entries, setEntries] = useState([]);
  const [selectedTabs, setSelectedTabs] = useState([]); // empty = All
  const [randOpen, setRandOpen] = useState(false);
  const [randType, setRandType] = useState("Either");
  const [randGenres, setRandGenres] = useState([]);
  const [randPeople, setRandPeople] = useState([]);
  const [randPick, setRandPick] = useState(null);
  const [viewMode, setViewMode] = useState("flat"); // flat | genre | service
  const [layout, setLayout] = useState("tiles"); // tiles | list
  const [filterServices, setFilterServices] = useState([]);
  const [filterGenres, setFilterGenres] = useState([]);
  const [showWatched, setShowWatched] = useState(false);
  const [activeTags, setActiveTags] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState("shuffle"); // shuffle | recent | alpha
  const [shuffleSeed] = useState(() => Math.random().toString(36).slice(2));
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [tags, setTags] = useState([]);
  const [status, setStatus] = useState("want");
  const [method, setMethod] = useState("type");
  const [thumbPreview, setThumbPreview] = useState(null);
  const [pendingBackdrop, setPendingBackdrop] = useState(null);
  const [aiStatus, setAiStatus] = useState("");
  const [syncStatus, setSyncStatus] = useState("Connecting…");
  const [serviceLogos, setServiceLogos] = useState({});
  const [candidates, setCandidates] = useState([]);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverData, setDiscoverData] = useState(null);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverFilter, setDiscoverFilter] = useState("movies"); // movies | shows
  const [dismissedIds, setDismissedIds] = useState([]);
  const [showDismissed, setShowDismissed] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [untaggedOpen, setUntaggedOpen] = useState(false);
  const [untaggedQueue, setUntaggedQueue] = useState([]);
  const [untaggedIndex, setUntaggedIndex] = useState(0);
  const [wizardTags, setWizardTags] = useState([]);
  const [navList, setNavList] = useState(null);
  const [navIndex, setNavIndex] = useState(0);
  const [relatedLoadingId, setRelatedLoadingId] = useState(null);
  const pendingNewEntryEnrichRef = useRef(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickCandidates, setQuickCandidates] = useState([]);
  const [quickResult, setQuickResult] = useState(null);
  const [quickLogo, setQuickLogo] = useState(null);
  const [quickStatus, setQuickStatus] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const cameraRef = useRef(null);
  const uploadRef = useRef(null);

  // Always start at the top — prevents the browser from restoring a scrolled
  // position from a previous visit, which hides the header on reopen.
  useEffect(() => {
    try { setShowWatched(localStorage.getItem("showWatched") === "1"); } catch {}
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
      window.history.scrollRestoration = "manual";
    }
    window.scrollTo(0, 0);
    // Content (like the Firestore list) can load in a moment after mount and
    // shift page height, which can nudge scroll position — re-assert after a beat.
    const t1 = setTimeout(() => window.scrollTo(0, 0), 150);
    const t2 = setTimeout(() => window.scrollTo(0, 0), 600);
    // pageshow fires even when a page is restored from cache (e.g. reopening
    // a link inside the Messages in-app browser), unlike a normal mount effect.
    function handlePageShow() { window.scrollTo(0, 0); }
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      window.removeEventListener("pageshow", handlePageShow);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  // Show a floating "back to top" button once scrolled down a bit
  useEffect(() => {
    function handleScroll() {
      setShowScrollTop(window.scrollY > 400);
    }
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  // ---------- Realtime sync ----------
  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, "entries"),
      (snap) => {
        const list = snap.docs.map((d) => {
          const e = { id: d.id, ...d.data() };
          if (e.genres) e.genres = mergeSports(e.genres);
          return e;
        });
        setEntries(list);
        setSyncStatus("Synced across devices");
        // "In Theaters" was removed as a category — migrate any leftover entries back to Want to Watch.
        list.forEach((e) => {
          if (e.status === "theaters") {
            updateDoc(doc(db, "entries", e.id), { status: "want" }).catch((err) => console.error(err));
          }
        });
      },
      (err) => {
        console.error(err);
        setSyncStatus("Couldn't connect to the shared list — check your connection");
      }
    );
    return () => unsub();
  }, []);

  async function handlePasteButton() {
    if (!navigator.clipboard || !navigator.clipboard.read) {
      setAiStatus("Pasting isn't supported here — try Take a pic or Screenshot instead.");
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith("image/"));
        if (imageType) {
          const blob = await item.getType(imageType);
          analyzePhoto(blob);
          return;
        }
      }
      setAiStatus("No image found on the clipboard — copy a screenshot first, then tap paste.");
    } catch (e) {
      setAiStatus("Couldn't access the clipboard here — try Take a pic or Screenshot instead.");
    }
  }

  // Listen for clipboard paste (e.g. Cmd+V / Ctrl+V of a screenshot) while the sheet is open
  useEffect(() => {
    if (!sheetOpen) return;
    function handlePaste(e) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            setMethod("paste");
            analyzePhoto(blob);
          }
          break;
        }
      }
    }
    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
  }, [sheetOpen]);

  // Fetch the official logo for each unique streaming service as new ones show up
  useEffect(() => {
    const services = [...new Set(entries.map((e) => e.service).filter(Boolean))];
    const missing = services.filter((s) => !(s in serviceLogos));
    if (missing.length === 0) return;
    missing.forEach(async (s) => {
      try {
        const res = await fetch("/api/provider-logo?service=" + encodeURIComponent(s));
        const data = await res.json();
        setServiceLogos((prev) => ({ ...prev, [s]: data.logoUrl || null }));
      } catch (e) {
        setServiceLogos((prev) => ({ ...prev, [s]: null }));
      }
    });
  }, [entries]);

  // ---------- Helpers ----------
  async function callApi(path, body, isGet) {
    const res = await fetch(path + (isGet ? "?" + new URLSearchParams(body) : ""), {
      method: isGet ? "GET" : "POST",
      headers: isGet ? {} : { "Content-Type": "application/json" },
      body: isGet ? undefined : JSON.stringify(body),
    });
    return res.json();
  }

  async function startLookup(title, serviceHint) {
    if (!title) return;
    setCandidates([]);
    setAiStatus("Searching…");
    try {
      const data = await callApi("/api/search-titles", { title }, true);
      const results = data.results || [];
      if (results.length <= 1) {
        setAiStatus("");
        const canonicalTitle = results[0]?.title || title;
        if (canonicalTitle !== title) setForm((f) => ({ ...f, title: canonicalTitle }));
        runEnrichment(canonicalTitle, results[0]?.year || "", serviceHint);
      } else {
        setAiStatus("");
        setCandidates(results);
      }
    } catch (e) {
      setAiStatus("");
      runEnrichment(title, "", serviceHint);
    }
  }

  function pickCandidate(c) {
    setForm((f) => ({ ...f, title: c.title, type: c.type, year: c.year || f.year }));
    if (c.posterUrl) setPendingBackdrop(c.posterUrl);
    setCandidates([]);
    runEnrichment(c.title, c.year);
  }

  async function runEnrichment(title, year, serviceHint) {
    const targetId = editingId; // capture at call time — safe even if user navigates away
    setAiStatus("Looking up details…");
    const enrichPromise = (async () => {
      try {
        const data = await callApi("/api/enrich", { title, year: year || "", serviceHint: serviceHint || "" });
        const gotSomething = data && (data.type || data.service || (data.genres && data.genres.length) || (data.cast && data.cast.length));
        setForm((f) => ({
          ...f,
          title: data.title || f.title,
          type: data.type || f.type,
          year: data.year ? String(data.year) : f.year,
          service: data.service || f.service,
          genres: (data.genres && data.genres.length) ? data.genres.join(", ") : f.genres,
          cast: (data.cast && data.cast.length) ? data.cast.join(", ") : f.cast,
          rtScore: data.rtScore ?? f.rtScore,
          rtLink: data.rtLink || f.rtLink,
          description: data.synopsis || f.description,
        }));
        if (targetId) {
          const fsPatch = {};
          if (data.type) fsPatch.type = data.type;
          if (data.year) fsPatch.year = String(data.year);
          if (data.service) fsPatch.service = data.service;
          if (data.genres && data.genres.length) fsPatch.genres = data.genres;
          if (data.cast && data.cast.length) fsPatch.cast = data.cast.join(", ");
          if (data.rtScore != null) fsPatch.rtScore = data.rtScore;
          if (data.rtLink) fsPatch.rtLink = data.rtLink;
          if (data.synopsis) fsPatch.description = data.synopsis;
          if (Object.keys(fsPatch).length) {
            updateDoc(doc(db, "entries", targetId), fsPatch).catch((e) => console.error(e));
          }
        }
        // fetch backdrop in parallel, non-blocking
        callApi("/api/backdrop", { title, type: data.type || "TV Show", year: data.year || year || "" }, true)
          .then((b) => {
            setPendingBackdrop(b.backdropUrl || null);
            if (b.watchLink) setForm((f) => ({ ...f, watchLink: b.watchLink }));
            if (targetId) {
              const bPatch = {};
              if (b.backdropUrl) bPatch.backdropUrl = b.backdropUrl;
              if (b.watchLink) bPatch.watchLink = b.watchLink;
              if (Object.keys(bPatch).length) updateDoc(doc(db, "entries", targetId), bPatch).catch(() => {});
            }
          })
          .catch(() => {});
        setAiStatus(gotSomething ? "" : "Found the picture, but couldn't pull details — tap Look up to try again, or fill in manually.");
        return data;
      } catch (e) {
        setAiStatus("Couldn't look that up — fill in manually");
        return null;
      }
    })();
    if (!targetId) {
      pendingNewEntryEnrichRef.current = { title, promise: enrichPromise };
    }
    return enrichPromise;
  }

  async function analyzePhoto(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result;
      const base64 = dataUrl.split(",")[1];
      const mediaType = file.type || "image/jpeg";
      setThumbPreview(dataUrl);
      setAiStatus("Reading the screen…");
      try {
        const result = await callApi("/api/analyze-image", { base64, mediaType });
        if (result && result.title) {
          setForm((f) => ({
            ...f,
            title: result.title,
            episode: result.episode && result.episode !== "null" ? result.episode : f.episode,
            service: result.service && result.service !== "null" ? result.service : f.service,
          }));
          if (result.episode && result.episode !== "null") {
            setStatus("watching");
          }
          await runEnrichment(result.title, "", result.service && result.service !== "null" ? result.service : "");
        } else {
          setAiStatus("Couldn't read the image — type the title instead");
        }
      } catch (e) {
        setAiStatus("Couldn't read the image — type the title instead");
      }
    };
    reader.readAsDataURL(file);
  }

  async function findRelated(entry) {
    setRelatedLoadingId(entry.id);
    try {
      const arr = await callApi("/api/related", { title: entry.title, genres: entry.genres || [] });
      if (!Array.isArray(arr) || arr.length === 0) {
        window.alert("Couldn't find similar titles for \"" + entry.title + "\" — try again in a moment.");
      } else {
        await updateDoc(doc(db, "entries", entry.id), { related: arr });
      }
    } catch (e) {
      console.error(e);
      window.alert("Find similar failed: " + e.message);
    }
    setRelatedLoadingId(null);
  }

  function openQuickLookup() {
    setQuickOpen(true);
    setQuickTitle("");
    setQuickCandidates([]);
    setQuickResult(null);
    setQuickLogo(null);
    setQuickStatus("");
  }
  function closeQuickLookup() { setQuickOpen(false); }

  async function runQuickSearch(title) {
    if (!title) return;
    setQuickCandidates([]);
    setQuickResult(null);
    setQuickStatus("Searching…");
    try {
      const data = await callApi("/api/search-titles", { title }, true);
      const results = data.results || [];
      if (results.length <= 1) {
        await runQuickEnrich(title, results[0]?.year || "");
      } else {
        setQuickStatus("");
        setQuickCandidates(results);
      }
    } catch (e) {
      await runQuickEnrich(title);
    }
  }

  async function pickQuickCandidate(c) {
    setQuickCandidates([]);
    await runQuickEnrich(c.title, c.year);
  }

  async function runQuickEnrich(title, year) {
    setQuickStatus("Looking up details…");
    try {
      const data = await callApi("/api/enrich", { title, year: year || "" });
      setQuickResult({ title, ...data });
      setQuickStatus("");
      if (data.service) {
        callApi("/api/provider-logo", { service: data.service }, true)
          .then((d) => setQuickLogo(d.logoUrl || null))
          .catch(() => setQuickLogo(null));
      } else {
        setQuickLogo(null);
      }
    } catch (e) {
      setQuickStatus("Couldn't look that up.");
    }
  }

  function addQuickResultToList() {
    if (!quickResult) return;
    setCandidates([]);
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      title: quickResult.title,
      type: quickResult.type || "TV Show",
      service: quickResult.service || "",
      genres: quickResult.genres ? quickResult.genres.join(", ") : "",
      cast: quickResult.cast ? quickResult.cast.join(", ") : "",
      rtScore: quickResult.rtScore ?? "",
      rtLink: quickResult.rtLink || "",
      description: quickResult.synopsis || "",
    });
    setTags([]);
    setStatus("want");
    setMethod("type");
    setThumbPreview(null);
    setPendingBackdrop(null);
    setShowLinkInput(false);
    setQuickOpen(false);
    setSheetOpen(true);
  }

  function normKey(title, type) {
    return `${(type || "").toLowerCase()}-${(title || "").trim().toLowerCase()}`;
  }
  function findExistingEntry(item) {
    const key = normKey(item.title, item.type);
    return visibleEntries.find((e) => normKey(e.title, e.type) === key) || null;
  }
  function handleDiscoverPick(item, presetStatus, serviceOverride) {
    const existing = findExistingEntry(item);
    if (existing) {
      setDiscoverOpen(false);
      openEdit(existing);
    } else {
      quickAddFromDiscover(item, presetStatus, serviceOverride);
    }
  }
  function discoverKey(item) { return `${item.type}-${item.id}`; }
  function filterDismissed(items) {
    return (items || []).filter((i) => !dismissedIds.includes(discoverKey(i)));
  }
  useEffect(() => {
    if (!untaggedOpen) return;
    const current = untaggedQueue[untaggedIndex] ? entries.find((e) => e.id === untaggedQueue[untaggedIndex]) : null;
    setWizardTags(current && current.tags ? current.tags : []);
  }, [untaggedIndex, untaggedOpen]);

  function openUntaggedWizard() {
    const ids = visibleEntries.filter((e) => !(e.tags && e.tags.length)).map((e) => e.id);
    setUntaggedQueue(ids);
    setUntaggedIndex(0);
    setWizardTags([]);
    setUntaggedOpen(true);
  }
  function closeUntaggedWizard() {
    setUntaggedOpen(false);
  }
  function toggleWizardTag(t) {
    setWizardTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }
  async function saveWizardTagsAndNext(current) {
    if (wizardTags.length === 0) {
      window.alert("Pick at least one — Larra, Eric, Maddie, or Family.");
      return;
    }
    try {
      await updateDoc(doc(db, "entries", current.id), { tags: wizardTags });
    } catch (e) {
      console.error(e);
    }
    setUntaggedIndex((i) => i + 1);
  }
  function skipWizardItem() {
    setUntaggedIndex((i) => i + 1);
  }

  async function loadDismissed() {
    try {
      const snap = await getDoc(doc(db, "meta", "discoverDismissed"));
      setDismissedIds(snap.exists() ? (snap.data().ids || []) : []);
    } catch (e) {
      setDismissedIds([]);
    }
  }
  async function dismissDiscoverItem(item) {
    const key = discoverKey(item);
    setDismissedIds((prev) => [...new Set([...prev, key])]);
    try {
      await setDoc(doc(db, "meta", "discoverDismissed"), { ids: arrayUnion(key) }, { merge: true });
    } catch (e) {
      console.error(e);
    }
  }
  async function restoreDiscoverItem(item) {
    const key = discoverKey(item);
    setDismissedIds((prev) => prev.filter((k) => k !== key));
    try {
      await updateDoc(doc(db, "meta", "discoverDismissed"), { ids: arrayRemove(key) });
    } catch (e) {
      console.error(e);
    }
  }
  function getDismissedItems() {
    if (!discoverData) return [];
    const all = [
      ...(discoverData.nowPlaying || []),
      ...(discoverData.upcoming || []),
      ...(discoverData.onTheAir || []),
      ...(discoverData.trending || []),
    ];
    const seen = new Set();
    const result = [];
    all.forEach((item) => {
      const key = discoverKey(item);
      if (dismissedIds.includes(key) && !seen.has(key)) {
        seen.add(key);
        result.push(item);
      }
    });
    return result;
  }

  async function openDiscover() {
    setDiscoverOpen(true);
    setShowDismissed(false);
    loadDismissed();
    if (discoverData) return;
    setDiscoverLoading(true);
    try {
      const data = await callApi("/api/discover", {}, true);
      setDiscoverData(data);
    } catch (e) {
      setDiscoverData({ trending: [], nowPlaying: [], upcoming: [] });
    }
    setDiscoverLoading(false);
  }

  function quickAddFromDiscover(item, presetStatus, serviceOverride) {
    setCandidates([]);
    setEditingId(null);
    setForm({ ...EMPTY_FORM, title: item.title, type: item.type, service: serviceOverride || "", description: item.overview || "" });
    setTags([]);
    setStatus(presetStatus || "consider");
    setMethod("type");
    setThumbPreview(null);
    setPendingBackdrop(item.backdropUrl || item.posterUrl || null);
    setShowLinkInput(false);
    setDiscoverOpen(false);
    setSheetOpen(true);
    runEnrichment(item.title, item.year, serviceOverride || "");
  }

  // ---------- Form open/close ----------
  function openAdd() {
    setCandidates([]);
    setShowLinkInput(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setTags([]);
    setStatus("want");
    setMethod("type");
    setThumbPreview(null);
    setPendingBackdrop(null);
    setAiStatus("");
    setNavList(null);
    setSheetOpen(true);
  }
  function openEdit(entry, navContext) {
    setCandidates([]);
    setShowLinkInput(false);
    setEditingId(entry.id);
    setForm({
      title: entry.title, type: entry.type, year: entry.year || "", service: entry.service || "",
      genres: (entry.genres || []).join(", "), cast: entry.cast || "",
      rtScore: entry.rtScore ?? "", rtLink: entry.rtLink || "",
      episode: entry.episode || "", notes: entry.notes || "", description: entry.description || "", watchLink: entry.watchLink || "",
    });
    setTags(entry.tags || []);
    setStatus(entry.status);
    setMethod("type");
    setThumbPreview(entry.backdropUrl || null);
    setPendingBackdrop(entry.backdropUrl || null);
    setAiStatus("");
    if (navContext) {
      setNavList(navContext.list);
      setNavIndex(navContext.index);
    } else {
      setNavList(null);
    }
    setSheetOpen(true);
  }
  function goToNavIndex(newIndex) {
    if (!navList || newIndex < 0 || newIndex >= navList.length) return;
    const nextEntry = entries.find((e) => e.id === navList[newIndex]);
    if (nextEntry) openEdit(nextEntry, { list: navList, index: newIndex });
  }
  function closeSheet() { setSheetOpen(false); setCandidates([]); setNavList(null); }

  function prefillFromRelated(title, type) {
    setEditingId(null);
    setForm({ ...EMPTY_FORM, title, type: type || "TV Show" });
    setTags([]); setStatus("want"); setMethod("type");
    setThumbPreview(null); setPendingBackdrop(null);
    setNavList(null);
    setSheetOpen(true);
    runEnrichment(title);
  }

  async function handleSave() {
    if (!form.title.trim()) return;
    if (tags.length === 0) {
      window.alert("Who's it for? Pick at least one — Larra, Eric, Maddie, or Family — before saving.");
      return;
    }
    if (!editingId) {
      const dupKey = normKey(form.title, form.type);
      const dup = visibleEntries.find((e) => normKey(e.title, e.type) === dupKey);
      if (dup) {
        const proceed = window.confirm(`"${form.title.trim()}" is already on your list (${dup.status}). Add it again as a separate entry anyway?`);
        if (!proceed) return;
      }
    }
    const genres = form.genres.split(",").map((s) => s.trim()).filter(Boolean);
    const payload = {
      title: form.title.trim(),
      type: form.type,
      year: form.year.trim(),
      service: form.service.trim(),
      genres,
      cast: form.cast.trim(),
      rtScore: form.rtScore === "" ? null : Number(form.rtScore),
      rtLink: form.rtLink.trim(),
      episode: form.episode.trim(),
      notes: form.notes.trim(),
      description: form.description.trim(),
      watchLink: form.watchLink.trim(),
      tags,
      status,
      backdropUrl: pendingBackdrop || null,
    };
    setSyncStatus("Saving…");
    try {
      if (editingId) {
        await updateDoc(doc(db, "entries", editingId), payload);
      } else {
        const docRef = await addDoc(collection(db, "entries"), { ...payload, related: [], createdAt: Date.now() });
        const pending = pendingNewEntryEnrichRef.current;
        if (pending && pending.title === form.title.trim()) {
          const newId = docRef.id;
          pending.promise.then((data) => {
            if (!data) return;
            const fsPatch = {};
            if (data.type) fsPatch.type = data.type;
            if (data.year) fsPatch.year = String(data.year);
            if (data.service) fsPatch.service = data.service;
            if (data.genres && data.genres.length) fsPatch.genres = data.genres;
            if (data.cast && data.cast.length) fsPatch.cast = data.cast.join(", ");
            if (data.rtScore != null) fsPatch.rtScore = data.rtScore;
            if (data.rtLink) fsPatch.rtLink = data.rtLink;
            if (data.synopsis) fsPatch.description = data.synopsis;
            if (Object.keys(fsPatch).length) updateDoc(doc(db, "entries", newId), fsPatch).catch(() => {});
          });
          pendingNewEntryEnrichRef.current = null;
        }
      }
      setSyncStatus("Synced across devices");
      setSelectedTabs((prev) => (!prev.length || prev.includes(status) ? prev : [...prev, status]));
      closeSheet();
    } catch (e) {
      console.error(e);
      setSyncStatus("Couldn't save — try again");
    }
  }

  async function moveStatus(id, newStatus) {
    const patch = { status: newStatus };
    if (newStatus === "watched") {
      const e = entries.find((x) => x.id === id);
      const seen = seenBy({ ...e, status: "watched", watchedBy: null });
      patch.watchedBy = [...new Set([...((e && e.watchedBy) || []), ...seen])];
    }
    try { await updateDoc(doc(db, "entries", id), patch); }
    catch (e) { console.error(e); }
  }
  async function archiveEntry(id) {
    try { await updateDoc(doc(db, "entries", id), { archived: true }); }
    catch (e) { console.error(e); }
  }
  async function restoreEntry(id) {
    try { await updateDoc(doc(db, "entries", id), { archived: false }); }
    catch (e) { console.error(e); }
  }
  async function removeEntry(id) {
    try { await deleteDoc(doc(db, "entries", id)); }
    catch (e) { console.error(e); }
  }
  // Mark one person as watched (or undo). Stays on the main list until both have.
  async function toggleSeen(e, person) {
    const seen = seenBy(e);
    const next = seen.includes(person) ? seen.filter((p) => p !== person) : [...seen, person];
    const patch = { watchedBy: next, tags: [...new Set([...(e.tags || []), ...VIEWERS])] };
    if (VIEWERS.every((p) => next.includes(p))) patch.status = "watched";
    else if (e.status === "watched") patch.status = "consider";
    try { await updateDoc(doc(db, "entries", e.id), patch); }
    catch (err) { console.error(err); }
  }
  // One person watched it; put it back on the main list for the other.
  async function shareWith(e, other) {
    try {
      await updateDoc(doc(db, "entries", e.id), {
        status: "consider",
        watchedBy: seenBy(e),
        tags: [...new Set([...(e.tags || []), other])],
      });
    } catch (err) { console.error(err); }
  }
  async function updateEpisode(id, val) {
    try { await updateDoc(doc(db, "entries", id), { episode: val }); }
    catch (e) { console.error(e); }
  }

  // ---------- Derived data ----------
  const visibleEntries = entries.filter((e) => !e.archived);
  const archivedEntries = entries.filter((e) => e.archived);
  const untaggedCount = visibleEntries.filter((e) => !(e.tags && e.tags.length)).length;

  const services = [...new Set(visibleEntries.map((e) => e.service).filter(Boolean))].sort();
  // "Sports - All" is a filter choice that covers every sports sub-genre.
  const isSports = (g) => g.startsWith("Sports - ");
  const genreSet = new Set(visibleEntries.flatMap((e) => e.genres || []));
  if ([...genreSet].some(isSports)) genreSet.add("Sports - All");
  const allGenres = [...genreSet].sort();
  const genrePicked = (g) => filterGenres.includes(g) || (isSports(g) && filterGenres.includes("Sports - All"));

  // Watched titles are hidden from All unless shown; a search on All still finds them.
  const mainEntries = showWatched ? visibleEntries : visibleEntries.filter((e) => e.status !== "watched");
  let filtered = selectedTabs.length
    ? visibleEntries.filter((e) => selectedTabs.includes(e.status))
    : (searchQuery.trim() ? [...visibleEntries] : [...mainEntries]);
  // Several services or genres can be picked; a title matching any of them shows.
  if (filterServices.length) filtered = filtered.filter((e) => filterServices.includes(e.service));
  if (filterGenres.length) filtered = filtered.filter((e) => (e.genres || []).some(genrePicked));
  if (activeTags.length) {
    filtered = filtered.filter((e) => {
      const eTags = e.tags || [];
      return activeTags.every((t) => eTags.includes(t) || eTags.includes("Family"));
    });
  }
  if (searchQuery.trim()) {
    const q = searchQuery.trim().toLowerCase();
    filtered = filtered.filter((e) => {
      const haystack = [
        e.title,
        e.cast,
        e.service,
        e.notes,
        ...(e.genres || []),
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(q);
    });
  }

  filtered = [...filtered].sort((a, b) => {
    if (sortBy === "shuffle") return shuffleRank(a.id, shuffleSeed) - shuffleRank(b.id, shuffleSeed);
    if (sortBy === "recent") return (b.createdAt || 0) - (a.createdAt || 0);
    return (a.title || "").localeCompare(b.title || "");
  });

  function toggleShowWatched() {
    setShowWatched((prev) => {
      try { localStorage.setItem("showWatched", prev ? "0" : "1"); } catch {}
      return !prev;
    });
  }

  // Randomizer: unwatched titles (Considering or Want to Watch) matching the choices.
  const randPool = visibleEntries.filter((e) => {
    if (e.status !== "consider" && e.status !== "want") return false;
    if (randType !== "Either" && e.type !== randType) return false;
    const seen = seenBy(e);
    if (randPeople.some((p) => seen.includes(p))) return false;
    const eTags = e.tags || [];
    if (!randPeople.every((p) => eTags.includes(p) || eTags.includes("Family"))) return false;
    return !randGenres.length || (e.genres || []).some((g) => randGenres.some((r) => g.toLowerCase().includes(r.toLowerCase())));
  });
  function rollPick() {
    const others = randPool.filter((e) => !randPick || e.id !== randPick);
    const from = others.length ? others : randPool;
    setRandPick(from.length ? from[Math.floor(Math.random() * from.length)].id : null);
  }
  const picked = randPool.find((e) => e.id === randPick) || null;
  const flip = (setter, v) => setter((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]));

  function toggleTagFilter(t) {
    setActiveTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  }

  function groupBy(field) {
    const groups = {};
    filtered.forEach((e) => {
      let keys;
      if (field === "genres") {
        keys = filterGenres.length ? (e.genres || []).filter(genrePicked) : (e.genres && e.genres.length ? e.genres : ["Uncategorized"]);
      } else {
        keys = [e.service || "Unlisted"];
      }
      keys.forEach((k) => {
        if (!groups[k]) groups[k] = [];
        groups[k].push(e);
      });
    });
    return Object.keys(groups).sort().map((k) => ({ key: k, items: groups[k] }));
  }

  const editingEntry = editingId ? entries.find((x) => x.id === editingId) : null;

  function renderItems(items) {
    const idList = items.map((e) => e.id);
    if (layout === "tiles") {
      return (
        <div className="tile-grid">
          {items.map((e, i) => (
            <Tile key={e.id} e={e} onOpen={() => openEdit(e, { list: idList, index: i })} logo={serviceLogos[e.service]} />
          ))}
        </div>
      );
    }
    return (
      <div className="list">
        {items.map((e, i) => (
          <Card key={e.id} e={e} onEdit={() => openEdit(e, { list: idList, index: i })} onDelete={archiveEntry} onMove={moveStatus}
            onRemove={removeEntry} onSeen={toggleSeen} onShare={shareWith}
            onEpisode={updateEpisode} onRelated={findRelated} onPickRelated={prefillFromRelated}
            relatedLoadingId={relatedLoadingId}
            logo={serviceLogos[e.service]} />
        ))}
      </div>
    );
  }

  return (
    <>
      <header>
        <div style={{ fontSize: "12px", letterSpacing: "0.15em", color: "var(--gold-dim)", marginBottom: "2px" }}>CVD</div>
        <a href="https://portals-gateway.vercel.app" style={{ position: "absolute", top: "14px", left: "14px", fontSize: "12px", fontWeight: 700, color: "var(--gold-dim)", textDecoration: "none", display: "flex", alignItems: "center", gap: "6px", fontFamily: "Georgia,serif" }}>
          <svg width="18" height="18" viewBox="0 0 64 64"><defs><linearGradient id="pmg1" x1="4" y1="2" x2="60" y2="62" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="#f6e3b4"/><stop offset=".5" stopColor="#c9a24b"/><stop offset="1" stopColor="#7a5a35"/></linearGradient></defs><circle cx="32" cy="32" r="30" fill="url(#pmg1)"/><circle cx="32" cy="32" r="26" fill="none" stroke="#1b1207" strokeOpacity=".28" strokeWidth="1.5"/><text x="32" y="43" fontFamily="Georgia,serif" fontStyle="italic" fontWeight="700" fontSize="30" fill="#1b1207" textAnchor="middle">V</text></svg>
          Portal Menu
        </a>
        <h1 className="marquee-font">🍿 WHAT TO WATCH</h1>
        <p>Snap it, type it, never lose it again.</p>
        <div className="sync-row">
          <div className={`sync-line ${syncStatus.startsWith("Couldn't") ? "error" : ""}`}>{syncStatus}</div>
          <button className="refresh-btn" onClick={() => window.location.reload()} title="Refresh">
            ⟳ Refresh
          </button>
        </div>
      </header>

      <div style={{ padding: "16px 16px 0", display: "flex", justifyContent: "center", gap: "10px", flexWrap: "wrap" }}>
        <button className="add-pill" onClick={openAdd}>
          <span style={{ fontSize: "16px" }}>➕</span> Add something
        </button>
        <button className="discover-pill" onClick={openDiscover}>
          🎬 New &amp; Upcoming
        </button>
        <button className="quick-pill" onClick={openQuickLookup}>
          🔍 Quick lookup
        </button>
        <button className="quick-pill" onClick={() => { setRandPick(null); setRandOpen(true); }}>
          🎲 Surprise me
        </button>
      </div>

      <div className="tabs">
        {["all", "consider", "want", "watching", "watched"].map((s) => (
          <div key={s} className={`tab ${(s === "all" ? !selectedTabs.length : selectedTabs.includes(s)) ? "active" : ""}`}
            onClick={() => setSelectedTabs((prev) => (s === "all" ? [] : prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))}>
            <span className="tab-label">
              {s === "all" ? "All" : s === "consider" ? "Considering" : s === "want" ? "Want to Watch" : s === "watching" ? "Watching" : "Watched"}
            </span>
            <span className="count">
              ({s === "all" ? mainEntries.length : visibleEntries.filter((e) => e.status === s).length})
            </span>
          </div>
        ))}
      </div>

      <div className="section-label">Group by</div>
      <div className="mode-row">
        <div className={`mode-btn ${viewMode === "flat" ? "active" : ""}`} onClick={() => setViewMode("flat")}>All</div>
        <div className={`mode-btn ${viewMode === "genre" ? "active" : ""}`} onClick={() => setViewMode("genre")}>By Genre</div>
        <div className={`mode-btn ${viewMode === "service" ? "active" : ""}`} onClick={() => setViewMode("service")}>By Service</div>
      </div>

      <div className="section-label section-label-divided">Layout</div>
      <div className="mode-row">
        <div className={`mode-btn ${layout === "tiles" ? "active" : ""}`} onClick={() => setLayout("tiles")}>🔳 Tiles</div>
        <div className={`mode-btn ${layout === "list" ? "active" : ""}`} onClick={() => setLayout("list")}>☰ List</div>
      </div>

      {(archivedEntries.length > 0 || untaggedCount > 0) && (
        <div className="archived-link-row">
          {untaggedCount > 0 && (
            <span className="archived-link" onClick={openUntaggedWizard} style={{ marginRight: "14px" }}>
              🏷️ Untagged ({untaggedCount})
            </span>
          )}
          {archivedEntries.length > 0 && (
            <span className="archived-link" onClick={() => setArchivedOpen(true)}>🗄 Archived ({archivedEntries.length})</span>
          )}
        </div>
      )}

      <div className="section-label section-label-divided">Search</div>
      <div style={{ padding: "0 16px 8px" }}>
        <div className="search-wrap">
          <input type="text" className="search-input" value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search title, cast, genre, service…" />
          {searchQuery && (
            <span className="search-clear" onClick={() => setSearchQuery("")}>✕</span>
          )}
        </div>
      </div>

      <div className="section-label section-label-divided">Filter &amp; sort</div>
      <div className="filters">
        <div className="filters-row">
          <div className="select-wrap">
            <select className="chip" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="shuffle">Sort: Shuffled</option>
              <option value="recent">Sort: Recent</option>
              <option value="alpha">Sort: A–Z</option>
            </select>
            <span className="select-arrow"><svg width="9" height="6" viewBox="0 0 9 6" fill="none"><path d="M1 1L4.5 5L8 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
          </div>
          <div className="select-wrap">
            <select className="chip" value="" onChange={(e) => { const v = e.target.value; if (v) setFilterServices((prev) => prev.includes(v) ? prev : [...prev, v]); }}>
              <option value="">+ Service</option>
              {services.filter((s) => !filterServices.includes(s)).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <span className="select-arrow"><svg width="9" height="6" viewBox="0 0 9 6" fill="none"><path d="M1 1L4.5 5L8 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
          </div>
          <div className="select-wrap">
            <select className="chip" value="" onChange={(e) => { const v = e.target.value; if (v) setFilterGenres((prev) => prev.includes(v) ? prev : [...prev, v]); }}>
              <option value="">+ Genre</option>
              {allGenres.filter((g) => !filterGenres.includes(g)).map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
            <span className="select-arrow"><svg width="9" height="6" viewBox="0 0 9 6" fill="none"><path d="M1 1L4.5 5L8 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
          </div>
        </div>
        <div className="filters-row">
          {["Larra", "Eric", "Maddie", "Family"].map((t) => (
            <div key={t} className={`chip ${activeTags.includes(t) ? "active" : ""}`} onClick={() => toggleTagFilter(t)}>{t}</div>
          ))}
        </div>
        {(filterServices.length > 0 || filterGenres.length > 0) && (
          <div className="filters-row">
            {filterServices.map((v) => (
              <div key={"s-" + v} className="chip active" onClick={() => setFilterServices((prev) => prev.filter((x) => x !== v))}>{v} ✕</div>
            ))}
            {filterGenres.map((v) => (
              <div key={"g-" + v} className="chip active" onClick={() => setFilterGenres((prev) => prev.filter((x) => x !== v))}>{v} ✕</div>
            ))}
          </div>
        )}
        <div className="filters-row">
          <div className={`chip ${showWatched ? "active" : ""}`} onClick={toggleShowWatched}>
            {showWatched ? "Hide watched" : "Show watched"}
          </div>
        </div>
        {(filterServices.length > 0 || filterGenres.length > 0 || activeTags.length > 0 || searchQuery) && (
          <div className="filters-row">
            <div className="chip clear-chip" onClick={() => { setFilterServices([]); setFilterGenres([]); setActiveTags([]); setSearchQuery(""); }}>
              ✕ Clear filters
            </div>
          </div>
        )}
      </div>

      {viewMode === "flat" && (
        filtered.length === 0 ? <EmptyState tab={selectedTabs.length === 1 ? selectedTabs[0] : selectedTabs.length ? "mixed" : "all"} /> : renderItems(filtered)
      )}

      {viewMode !== "flat" && (
        filtered.length === 0 ? <EmptyState tab={selectedTabs.length === 1 ? selectedTabs[0] : selectedTabs.length ? "mixed" : "all"} /> :
          groupBy(viewMode === "genre" ? "genres" : "service").map((group) => (
            <div key={group.key}>
              <div className="shelf-heading">{group.key}</div>
              {renderItems(group.items)}
            </div>
          ))
      )}

      {untaggedOpen && (() => {
        const current = untaggedIndex < untaggedQueue.length
          ? entries.find((e) => e.id === untaggedQueue[untaggedIndex])
          : null;
        return (
          <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) closeUntaggedWizard(); }}>
            <div className="sheet">
              <div className="sheet-header-bar">
                <h2>🏷️ Tag as you go</h2>
                <button className="sheet-close" onClick={closeUntaggedWizard}>✕ Close</button>
              </div>
              <div className="sheet-inner" style={{ paddingBottom: "28px" }}>
                {current ? (
                  <>
                    <div className="wizard-progress">{untaggedIndex + 1} of {untaggedQueue.length}</div>
                    {current.backdropUrl && <img className="wizard-thumb" src={current.backdropUrl} alt="" />}
                    <div className="wizard-title">{current.title}</div>
                    <div className="wizard-sub">{current.type}</div>
                    <label>Who's it for</label>
                    <div className="multichip-row">
                      {["Larra", "Eric", "Maddie", "Family"].map((t) => (
                        <div key={t} className={`multichip ${wizardTags.includes(t) ? "on" : ""}`}
                          onClick={() => toggleWizardTag(t)}>{t}</div>
                      ))}
                    </div>
                    <div className="sheet-actions" style={{ position: "static", background: "none" }}>
                      <button className="btn-mini" disabled={untaggedIndex === 0}
                        onClick={() => setUntaggedIndex((i) => Math.max(0, i - 1))} style={{ opacity: untaggedIndex === 0 ? 0.4 : 1 }}>
                        ‹ Prior
                      </button>
                      <button className="btn-mini" disabled={untaggedIndex >= untaggedQueue.length - 1}
                        onClick={() => setUntaggedIndex((i) => Math.min(untaggedQueue.length - 1, i + 1))}
                        style={{ opacity: untaggedIndex >= untaggedQueue.length - 1 ? 0.4 : 1 }}>
                        Next ›
                      </button>
                    </div>
                    <div className="sheet-actions" style={{ position: "static", background: "none" }}>
                      <button className="btn-full ghost" onClick={skipWizardItem}>Skip</button>
                      <button className="btn-full primary" onClick={() => saveWizardTagsAndNext(current)}>Save &amp; Next</button>
                    </div>
                  </>
                ) : (
                  <div className="empty">
                    <div style={{ fontSize: "36px", marginBottom: "8px" }}>🎉</div>
                    <div className="big">All tagged!</div>
                    Nothing left to go through.
                    <div style={{ marginTop: "16px" }}>
                      <button className="btn-full primary" onClick={closeUntaggedWizard}>Done</button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {randOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) setRandOpen(false); }}>
          <div className="sheet">
            <div className="sheet-header-bar">
              <h2>🎲 Surprise me</h2>
              <button className="sheet-close" onClick={() => setRandOpen(false)}>✕ Close</button>
            </div>
            <div className="sheet-inner" style={{ paddingBottom: "28px" }}>
              <label>TV or movie</label>
              <div className="multichip-row">
                {[["Either", "Either"], ["Movie", "Movie"], ["TV Show", "TV"]].map(([v, label]) => (
                  <div key={v} className={`multichip ${randType === v ? "on" : ""}`} onClick={() => setRandType(v)}>{label}</div>
                ))}
              </div>
              <label>Genre (pick any, or none for all)</label>
              <div className="multichip-row">
                {["Comedy", "Drama", "Thriller", "Mystery", "Action", "Romance", "Horror", "Documentary", "Family", "Sports"].map((g) => (
                  <div key={g} className={`multichip ${randGenres.includes(g) ? "on" : ""}`} onClick={() => flip(setRandGenres, g)}>{g}</div>
                ))}
              </div>
              <label>Who is watching</label>
              <div className="multichip-row">
                {VIEWERS.map((p) => (
                  <div key={p} className={`multichip ${randPeople.includes(p) ? "on" : ""}`} onClick={() => flip(setRandPeople, p)}>{p}</div>
                ))}
              </div>
              <button className="btn-full primary" onClick={rollPick} disabled={!randPool.length}>
                {randPool.length ? `${picked ? "Pick again" : "Pick something"} (${randPool.length} choices)` : "Nothing matches"}
              </button>
              {picked && (
                <div className="archived-row" style={{ marginTop: "14px" }}>
                  <div>
                    <div className="archived-title">{picked.title}</div>
                    <div className="archived-sub">
                      {[picked.type, picked.year, picked.service, picked.rtScore ? `🍅 ${picked.rtScore}%` : "", (picked.genres || []).join(", ")].filter(Boolean).join(" · ")}
                    </div>
                    {picked.description && <div className="archived-sub">{picked.description}</div>}
                  </div>
                  <button className="btn-mini primary" style={{ flexShrink: 0 }} onClick={() => { setRandOpen(false); openEdit(picked); }}>Open</button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {archivedOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) setArchivedOpen(false); }}>
          <div className="sheet">
            <div className="sheet-header-bar">
              <h2>🗄 Archived</h2>
              <button className="sheet-close" onClick={() => setArchivedOpen(false)}>✕ Close</button>
            </div>
            <div className="sheet-inner" style={{ paddingBottom: "28px" }}>
              {archivedEntries.length === 0 ? (
                <div className="empty">
                  <div style={{ fontSize: "36px", marginBottom: "8px" }}>🗄</div>
                  <div className="big">Nothing archived</div>
                  Things you archive show up here instead of disappearing forever.
                </div>
              ) : (
                archivedEntries.map((e) => (
                  <div key={e.id} className="archived-row">
                    <div>
                      <div className="archived-title">{e.title}</div>
                      <div className="archived-sub">{e.type}{e.year ? ` (${e.year})` : ""}</div>
                    </div>
                    <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
                      <button className="btn-mini primary" onClick={() => restoreEntry(e.id)}>Restore</button>
                      <button className="btn-mini" onClick={() => { if (window.confirm("Delete forever? This can't be undone.")) removeEntry(e.id); }}>
                        Delete forever
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {quickOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) closeQuickLookup(); }}>
          <div className="sheet">
            <div className="sheet-header-bar">
              <h2>🔍 Quick Lookup</h2>
              <button className="sheet-close" onClick={closeQuickLookup}>✕ Close</button>
            </div>
            <div className="sheet-inner" style={{ paddingBottom: "28px" }}>
              <label>Title</label>
              <div style={{ display: "flex", gap: "8px" }}>
                <input type="text" value={quickTitle} style={{ flex: 1 }}
                  onChange={(e) => setQuickTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && quickTitle.trim()) {
                      e.preventDefault();
                      runQuickSearch(quickTitle.trim());
                    }
                  }}
                  placeholder="e.g. Severance" />
                <button type="button" className="btn-mini primary" style={{ flexShrink: 0 }}
                  onClick={() => quickTitle.trim() && runQuickSearch(quickTitle.trim())}>
                  Look up
                </button>
              </div>

              {quickStatus && <div className="status-line"><div className="spinner"></div><span>{quickStatus}</span></div>}

              {quickCandidates.length > 0 && (
                <div className="candidate-picker">
                  <div className="candidate-picker-label">More than one match — which one?</div>
                  {quickCandidates.map((c) => (
                    <div key={c.id} className="candidate-row" onClick={() => pickQuickCandidate(c)}>
                      {c.posterUrl ? (
                        <img src={c.posterUrl} alt="" className="candidate-poster" />
                      ) : (
                        <div className="candidate-poster candidate-poster-fallback">🎬</div>
                      )}
                      <div>
                        <div className="candidate-title">{c.title}</div>
                        <div className="candidate-sub">{c.type}{c.year ? " · " + c.year : ""}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {quickResult && (
                <div className="quick-result">
                  <div className="quick-result-title">
                    {quickResult.title}{quickResult.year ? ` (${quickResult.year})` : ""}
                  </div>
                  <div className="quick-result-sub">
                    {quickResult.type}{quickResult.cast && quickResult.cast.length ? " · " + quickResult.cast.slice(0, 3).join(", ") : ""}
                  </div>
                  <div className="quick-result-row">
                    {quickLogo ? (
                      <img className="service-logo-chip" src={quickLogo} alt={quickResult.service} title={quickResult.service} />
                    ) : (
                      quickResult.service && <span className="tagchip">{quickResult.service}</span>
                    )}
                    {quickResult.rtScore !== null && quickResult.rtScore !== undefined && (
                      <a className="rt-badge" href={quickResult.rtLink || "#"} target="_blank" rel="noopener noreferrer">
                        <span className={rtClass(quickResult.rtScore)}>🍅</span>{quickResult.rtScore}% <span className="rt-link-icon">↗</span>
                      </a>
                    )}
                  </div>
                  {quickResult.genres && quickResult.genres.length > 0 && (
                    <div className="chips-row" style={{ marginTop: "8px" }}>
                      {quickResult.genres.map((g) => <span key={g} className="tagchip">{g}</span>)}
                    </div>
                  )}
                  {quickResult.synopsis && (
                    <p className="quick-result-synopsis">{quickResult.synopsis}</p>
                  )}
                  <button className="btn-full primary" style={{ marginTop: "16px" }} onClick={addQuickResultToList}>
                    + Add to my list
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showScrollTop && (
        <button className="scroll-top-btn" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} title="Back to top">
          ↑
        </button>
      )}

      {discoverOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) setDiscoverOpen(false); }}>
          <div className="sheet">
            <div className="sheet-header-bar">
              <h2>🎬 New &amp; Upcoming</h2>
              <button className="sheet-close" onClick={() => setDiscoverOpen(false)}>✕ Close</button>
            </div>
            <div className="sheet-inner" style={{ paddingBottom: "28px" }}>
              <div className="mode-row" style={{ padding: "0 0 8px" }}>
                <div className={`mode-btn ${discoverFilter === "movies" ? "active" : ""}`} onClick={() => setDiscoverFilter("movies")}>🎬 Movies</div>
                <div className={`mode-btn ${discoverFilter === "shows" ? "active" : ""}`} onClick={() => setDiscoverFilter("shows")}>📺 Shows</div>
              </div>
              {dismissedIds.length > 0 && (
                <div className="show-dismissed-toggle" onClick={() => setShowDismissed((v) => !v)}>
                  {showDismissed ? "← Back to browsing" : `Show dismissed (${dismissedIds.length})`}
                </div>
              )}
              {discoverLoading && (
                <div className="status-line"><div className="spinner"></div><span>Loading…</span></div>
              )}
              {showDismissed && !discoverLoading && (
                <DiscoverRow title="Dismissed" items={getDismissedItems()}
                  onPick={(item) => handleDiscoverPick(item, "consider")}
                  onRestore={restoreDiscoverItem}
                  isOnList={(item) => !!findExistingEntry(item)} />
              )}
              {!showDismissed && discoverData && !discoverLoading && (() => {
                const nowPlaying = filterDismissed(discoverData.nowPlaying || []);
                const upcoming = filterDismissed(discoverData.upcoming || []);
                const onTheAir = filterDismissed(discoverData.onTheAir || []);
                const trending = discoverData.trending || [];
                const trendingMovies = filterDismissed(trending.filter((x) => x.type === "Movie"));
                const trendingShows = filterDismissed(trending.filter((x) => x.type === "TV Show"));
                return (
                  <>
                    {discoverFilter === "movies" ? (
                      <>
                        <DiscoverRow title="In Theaters Now" items={nowPlaying}
                          onPick={(item) => handleDiscoverPick(item, "want", "In Theaters")}
                          onDismiss={dismissDiscoverItem} isOnList={(item) => !!findExistingEntry(item)} />
                        <DiscoverRow title="Trending This Week" items={trendingMovies}
                          onPick={(item) => handleDiscoverPick(item, "consider", nowPlaying.some((n) => n.id === item.id) ? "In Theaters" : undefined)}
                          onDismiss={dismissDiscoverItem} isOnList={(item) => !!findExistingEntry(item)} />
                        <DiscoverRow title="Coming Soon" items={upcoming}
                          onPick={(item) => handleDiscoverPick(item, "consider")}
                          onDismiss={dismissDiscoverItem} isOnList={(item) => !!findExistingEntry(item)} />
                        {nowPlaying.length === 0 && upcoming.length === 0 && trendingMovies.length === 0 && (
                          <div className="empty"><div className="big">Nothing here</div>Either nothing loaded, or you've dismissed everything in this category.</div>
                        )}
                      </>
                    ) : (
                      <>
                        <DiscoverRow title="New Episodes This Week" items={onTheAir}
                          onPick={(item) => handleDiscoverPick(item, "want")}
                          onDismiss={dismissDiscoverItem} isOnList={(item) => !!findExistingEntry(item)} />
                        <DiscoverRow title="Trending This Week" items={trendingShows}
                          onPick={(item) => handleDiscoverPick(item, "consider")}
                          onDismiss={dismissDiscoverItem} isOnList={(item) => !!findExistingEntry(item)} />
                        {onTheAir.length === 0 && trendingShows.length === 0 && (
                          <div className="empty"><div className="big">Nothing here</div>Either nothing loaded, or you've dismissed everything in this category.</div>
                        )}
                      </>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {sheetOpen && (
        <div className="overlay show" onClick={(e) => { if (e.target.classList.contains("overlay")) closeSheet(); }}>
          <div className="sheet">
            <div className="sheet-header-bar">
              <h2>{editingId ? "Edit" : "Add something"}</h2>
              <button className="sheet-close" onClick={closeSheet}>✕ Close</button>
            </div>
            {navList && (
              <div className="nav-row">
                <button className="btn-mini" disabled={navIndex === 0} style={{ opacity: navIndex === 0 ? 0.4 : 1 }}
                  onClick={() => goToNavIndex(navIndex - 1)}>‹ Prior</button>
                <span className="nav-count">{navIndex + 1} of {navList.length}</span>
                <button className="btn-mini" disabled={navIndex >= navList.length - 1} style={{ opacity: navIndex >= navList.length - 1 ? 0.4 : 1 }}
                  onClick={() => goToNavIndex(navIndex + 1)}>Next ›</button>
              </div>
            )}
            {(thumbPreview || pendingBackdrop) && (
              <img className="sheet-hero" src={thumbPreview || pendingBackdrop} alt="" />
            )}
            <div className="sheet-inner">
              {editingEntry && (
                <div className="card-actions" style={{ marginBottom: "8px" }}>
                  {editingEntry.watchLink && (
                    <a className="btn-mini primary" href={editingEntry.watchLink} target="_blank" rel="noopener noreferrer">▶ Watch now</a>
                  )}
                  <button className="btn-mini" onClick={() => findRelated(editingEntry)} disabled={relatedLoadingId === editingEntry.id}>
                    {relatedLoadingId === editingEntry.id ? "Finding…" : "Find similar"}
                  </button>
                  <button className="btn-mini" onClick={() => { if (window.confirm(`Archive "${editingEntry.title}"? You can restore it later from the Archived list.`)) { archiveEntry(editingId); closeSheet(); } }}>Archive</button>
                  <button className="btn-mini" onClick={() => { if (window.confirm(`Delete "${editingEntry.title}" forever? This can't be undone.`)) { removeEntry(editingId); closeSheet(); } }}>Delete</button>
                  {editingEntry.status === "watched" && seenBy(editingEntry).length === 1 ? (
                    <button className="btn-mini" onClick={() => { shareWith(editingEntry, VIEWERS.find((p) => !seenBy(editingEntry).includes(p))); closeSheet(); }}>
                      {VIEWERS.find((p) => !seenBy(editingEntry).includes(p))} should consider
                    </button>
                  ) : VIEWERS.map((p) => (
                    <button key={p} className="btn-mini" onClick={() => { toggleSeen(editingEntry, p); closeSheet(); }}>
                      {seenBy(editingEntry).includes(p) ? `Undo ${p} watched` : `${p} watched`}
                    </button>
                  ))}
                </div>
              )}

              <div className="method-row">
                {[["type", "⌨", "Type it"], ["photo", "📷", "Take a pic"], ["upload", "🖼", "Screenshot"], ["paste", "📋", "Paste image"]].map(([m, ic, label]) => (
                  <div key={m} className={`method-btn ${method === m ? "active" : ""}`}
                    onClick={() => {
                      setMethod(m);
                      if (m === "photo") cameraRef.current?.click();
                      if (m === "upload") uploadRef.current?.click();
                    }}>
                    <span className="ic">{ic}</span>{label}
                  </div>
                ))}
              </div>
              {method === "paste" && (
                <div style={{ marginTop: "6px" }}>
                  <div className="status-line" style={{ color: "var(--text-muted)", marginBottom: "8px" }}>
                    On a computer: copy a screenshot, then press ⌘V or Ctrl+V anywhere on this screen.
                  </div>
                  <button type="button" className="btn-mini primary" onClick={handlePasteButton}>
                    📋 Tap to paste
                  </button>
                </div>
              )}
              <input ref={cameraRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }}
                onChange={(e) => e.target.files[0] && analyzePhoto(e.target.files[0])} />
              <input ref={uploadRef} type="file" accept="image/*" style={{ display: "none" }}
                onChange={(e) => e.target.files[0] && analyzePhoto(e.target.files[0])} />

              <label>Title</label>
              <div style={{ display: "flex", gap: "8px" }}>
                <input type="text" value={form.title} style={{ flex: 1 }}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && form.title.trim()) {
                      e.preventDefault();
                      startLookup(form.title.trim(), form.service.trim());
                    }
                  }}
                  placeholder="e.g. Desperate Housewives" />
                <button type="button" className="btn-mini primary" style={{ flexShrink: 0 }}
                  onClick={() => form.title.trim() && startLookup(form.title.trim(), form.service.trim())}>
                  Look up
                </button>
              </div>

              {candidates.length > 0 && (
                <div className="candidate-picker">
                  <div className="candidate-picker-label">More than one match — which one?</div>
                  {candidates.map((c) => (
                    <div key={c.id} className="candidate-row" onClick={() => pickCandidate(c)}>
                      {c.posterUrl ? (
                        <img src={c.posterUrl} alt="" className="candidate-poster" />
                      ) : (
                        <div className="candidate-poster candidate-poster-fallback">🎬</div>
                      )}
                      <div>
                        <div className="candidate-title">{c.title}</div>
                        <div className="candidate-sub">{c.type}{c.year ? " · " + c.year : ""}</div>
                      </div>
                    </div>
                  ))}
                  <div className="candidate-dismiss" onClick={() => { setCandidates([]); runEnrichment(form.title.trim()); }}>
                    None of these — search anyway
                  </div>
                </div>
              )}


              {aiStatus && <div className="status-line"><div className="spinner"></div><span>{aiStatus}</span></div>}

              <label>Status</label>
              <div className="multichip-row">
                {[["consider", "Considering"], ["want", "Want to Watch"], ["watching", "Watching"], ["watched", "Watched"]].map(([s, label]) => (
                  <div key={s} className={`multichip ${status === s ? "on" : ""}`} onClick={() => setStatus(s)}>{label}</div>
                ))}
              </div>

              <label>Who's it for</label>
              <div className="multichip-row">
                {["Larra", "Eric", "Maddie", "Family"].map((t) => (
                  <div key={t} className={`multichip ${tags.includes(t) ? "on" : ""}`}
                    onClick={() => setTags((prev) => prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t])}>{t}</div>
                ))}
              </div>

              <label>Type</label>
              <div className="select-wrap select-wrap-full">
                <select className="full" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                  <option value="Movie">Movie</option>
                  <option value="TV Show">TV Show</option>
                </select>
                <span className="select-arrow select-arrow-full"><svg width="9" height="6" viewBox="0 0 9 6" fill="none"><path d="M1 1L4.5 5L8 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
              </div>

              <label>What it's about</label>
              <textarea className="description-field" value={form.description}
                onChange={(e) => { setForm({ ...form, description: e.target.value }); e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; }}
                ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; } }}
                placeholder="A short synopsis will fill in automatically after Look up." />

              <label>Streaming service / network</label>
              <input type="text" value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })} placeholder="e.g. Hulu, Netflix, ABC" />

              <label>Rotten Tomatoes score</label>
              {form.rtScore !== "" && (
                <a className="rt-badge" href={form.rtLink || "#"} target="_blank" rel="noopener noreferrer" style={{ marginBottom: "8px" }}>
                  <span className={rtClass(form.rtScore)}>🍅</span>{form.rtScore}%
                </a>
              )}
              <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <input type="text" value={form.rtScore} style={{ flex: "0 0 90px" }}
                  onChange={(e) => setForm({ ...form, rtScore: e.target.value })} placeholder="e.g. 81" />
                {showLinkInput ? (
                  <input type="text" value={form.rtLink} style={{ flex: 1 }} autoFocus
                    onChange={(e) => setForm({ ...form, rtLink: e.target.value })} placeholder="Link to reviews (https://...)" />
                ) : (
                  <span className="edit-link-toggle" onClick={() => setShowLinkInput(true)}>✎ Edit link</span>
                )}
              </div>

              <label>Genres (comma separated)</label>
              <input type="text" value={form.genres} onChange={(e) => setForm({ ...form, genres: e.target.value })} placeholder="e.g. Drama, Mystery, Dark Comedy" />

              <label>Top cast</label>
              <input type="text" value={form.cast} onChange={(e) => setForm({ ...form, cast: e.target.value })} placeholder="e.g. Teri Hatcher, Felicity Huffman" />

              {(status === "watching" || status === "watched") && form.type === "TV Show" && (
                <>
                  <label>Where you left off (e.g. Season 3, Ep 7)</label>
                  <input type="text" value={form.episode} onChange={(e) => setForm({ ...form, episode: e.target.value })} placeholder="Season 3, Episode 7" />
                </>
              )}

              <label>Notes</label>
              <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Anything worth remembering..." />

              <div className="sheet-actions">
                <button className="btn-full ghost" onClick={closeSheet}>Cancel</button>
                <button className="btn-full primary" onClick={handleSave}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function DiscoverRow({ title, items, onPick, onDismiss, onRestore, isOnList }) {
  if (!items || items.length === 0) {
    if (onRestore) return <div className="empty"><div className="big">Nothing dismissed</div>Items you dismiss will show up here so you can bring them back.</div>;
    return null;
  }
  return (
    <div style={{ marginBottom: "22px" }}>
      <div className="discover-heading">{title}</div>
      <div className="discover-scroll">
        {items.map((item) => {
          const already = isOnList && isOnList(item);
          return (
            <div key={item.id + item.type} className="discover-card" onClick={() => onPick(item)}>
              {item.posterUrl ? (
                <img src={item.posterUrl} alt="" />
              ) : (
                <div className="discover-fallback">🎬</div>
              )}
              {(onDismiss || onRestore) && (
                <button className="discover-dismiss" title={onRestore ? "Restore" : "Not interested"}
                  onClick={(ev) => { ev.stopPropagation(); onRestore ? onRestore(item) : onDismiss(item); }}>
                  {onRestore ? "↺" : "−"}
                </button>
              )}
              {already ? (
                <div className="discover-onlist">✓ On list</div>
              ) : (
                <div className="discover-add">+</div>
              )}
              <div className="discover-title">{item.title}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function EmptyState({ tab }) {
  const msg = {
    mixed: "Nothing matches those choices.",
    all: "Nothing tracked yet. Tap + to add the first thing.",
    consider: "Nothing to weigh in on yet. Add something you're on the fence about.",
    want: "Nothing on the list yet. Tap + to add the next thing you hear about.",
    watching: "Nothing in progress. Move something here once you start it.",
    watched: "Nothing watched yet — your history will collect here.",
  };
  return (
    <div className="empty">
      <div style={{ fontSize: "40px", marginBottom: "10px" }}>🍿</div>
      <div className="big">Empty for now</div>{msg[tab]}
    </div>
  );
}

const VIEWERS = ["Larra", "Eric"];

// Who has seen it. Older "watched" entries have no watchedBy, so fall back to the tags.
function seenBy(e) {
  if (e.watchedBy) return e.watchedBy;
  if (e.status !== "watched") return [];
  const tags = e.tags || [];
  return VIEWERS.filter((p) => tags.includes(p) || tags.includes("Family"));
}

function rtClass(score) {
  if (score === null || score === undefined || score === "") return "";
  return Number(score) >= 60 ? "rt-fresh" : "rt-rotten";
}

function Tile({ e, onOpen, logo }) {
  return (
    <div className="tile" onClick={() => onOpen(e)}>
      <div className="tile-media">
        <div className={`tile-status-dot ${e.status}`}></div>
        {e.rtScore !== null && e.rtScore !== undefined && e.rtScore !== "" && (
          <a className={`tile-rt ${rtClass(e.rtScore)}`} href={e.rtLink || "#"} target="_blank" rel="noopener noreferrer"
            onClick={(ev) => ev.stopPropagation()}>
            🍅 {e.rtScore}% <span className="rt-link-icon">↗</span>
          </a>
        )}
        {logo && <img className="tile-service-logo" src={logo} alt={e.service} title={e.service} />}
        {e.backdropUrl ? (
          <img src={e.backdropUrl} alt="" />
        ) : (
          <div className="tile-fallback">🍿</div>
        )}
      </div>
      <div className="tile-caption">
        <div className="tile-title">{e.title}</div>
        <div className="tile-sub">
          {!logo && <span>{e.service || e.type}</span>}
          {e.episode ? <span>{e.episode}</span> : null}
          {e.status !== "watched" && seenBy(e).length ? <span>✓ {seenBy(e).join(", ")} watched</span> : null}
        </div>
      </div>
    </div>
  );
}

function Card({ e, onEdit, onDelete, onRemove, onSeen, onShare, onMove, onEpisode, onRelated, onPickRelated, logo, relatedLoadingId }) {
  const [epVal, setEpVal] = useState(e.episode || "");
  useEffect(() => setEpVal(e.episode || ""), [e.episode]);

  return (
    <div className={`card ${e.status}`}>
      {e.backdropUrl && (
        <div className="card-backdrop-wrap">
          <img className="card-backdrop" src={e.backdropUrl} alt="" />
          <div className="card-backdrop-fade"></div>
        </div>
      )}
      <div className="card-body">
        <div className="card-top">
          <div>
            <p className="card-title">{e.title}</p>
            <p className="card-sub">
              {e.type}{e.year ? " (" + e.year + ")" : ""}{e.cast ? " · " + e.cast : ""}
              {" · "}<span style={{ color: e.status === "watching" ? "var(--gold)" : e.status === "watched" ? "var(--green)" : e.status === "consider" ? "var(--teal)" : "var(--text-muted)" }}>
                {e.status === "consider" ? "Considering" : e.status === "want" ? "Want to Watch" : e.status === "watching" ? "Watching" : "Watched"}
              </span>
            </p>
          </div>
          {e.rtScore !== null && e.rtScore !== undefined && e.rtScore !== "" && (
            <a className="rt-badge" href={e.rtLink || "#"} target="_blank" rel="noopener noreferrer">
              <span className={rtClass(e.rtScore)}>🍅</span>{e.rtScore}% <span className="rt-link-icon">↗</span>
            </a>
          )}
        </div>
        <div className="chips-row">
          {e.service && (logo ? <img className="service-logo-chip" src={logo} alt={e.service} title={e.service} /> : <span className="tagchip">{e.service}</span>)}
          {(e.genres || []).map((g) => <span key={g} className="tagchip">{g}</span>)}
          {(e.tags || []).map((t) => <span key={t} className="tagchip person">{t}</span>)}
          {seenBy(e).map((p) => <span key={"seen-" + p} className="tagchip">✓ {p} watched</span>)}
        </div>

        {e.status === "watching" && e.type === "TV Show" ? (
          <div className="progress-row">📍
            <input type="text" value={epVal} onChange={(ev) => setEpVal(ev.target.value)}
              onBlur={() => onEpisode(e.id, epVal)} placeholder="Season / episode" />
          </div>
        ) : e.episode ? (
          <div className="progress-row">📍 Stopped at {e.episode}</div>
        ) : null}

        {e.related && e.related.length > 0 && (
          <div className="related-box">
            <div className="lbl">Because you liked this</div>
            {e.related.map((r) => (
              <span key={r.title} className="related-item" onClick={() => onPickRelated(r.title, r.type)}>{r.title}</span>
            ))}
          </div>
        )}

        <div className="card-actions">
          {e.watchLink && (
            <a className="btn-mini primary" href={e.watchLink} target="_blank" rel="noopener noreferrer">▶ Watch now</a>
          )}
          {e.status === "consider" && <>
            <button className="btn-mini" onClick={() => onMove(e.id, "want")}>Add to my list</button>
            <button className="btn-mini" onClick={() => onMove(e.id, "watching")}>Start watching</button>
          </>}
          {e.status === "want" && <button className="btn-mini" onClick={() => onMove(e.id, "watching")}>Start watching</button>}
          {e.status === "watching" && <>
            <button className="btn-mini" onClick={() => onMove(e.id, "watched")}>Mark watched</button>
            <button className="btn-mini" onClick={() => onMove(e.id, "want")}>Move to Want to Watch</button>
          </>}
          {e.status === "watched" && <button className="btn-mini" onClick={() => onMove(e.id, "watching")}>Watch again</button>}
          <button className="btn-mini" onClick={() => onRelated(e)} disabled={relatedLoadingId === e.id}>
            {relatedLoadingId === e.id ? "Finding…" : "Find similar"}
          </button>
          {e.status === "watched" && seenBy(e).length === 1 ? (
            <button className="btn-mini" onClick={() => onShare(e, VIEWERS.find((p) => !seenBy(e).includes(p)))}>
              {VIEWERS.find((p) => !seenBy(e).includes(p))} should consider
            </button>
          ) : VIEWERS.map((p) => (
            <button key={p} className="btn-mini" onClick={() => onSeen(e, p)}>
              {seenBy(e).includes(p) ? `Undo ${p} watched` : `${p} watched`}
            </button>
          ))}
          <button className="btn-mini" onClick={() => onEdit(e)}>Edit</button>
          <button className="btn-mini" onClick={() => { if (window.confirm(`Archive "${e.title}"? You can restore it later from the Archived list.`)) onDelete(e.id); }}>Archive</button>
          <button className="btn-mini" onClick={() => { if (window.confirm(`Delete "${e.title}" forever? This can't be undone.`)) onRemove(e.id); }}>Delete</button>
        </div>
      </div>
    </div>
  );
}

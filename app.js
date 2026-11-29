
const SUPABASE_URL = "https://olklbwxkyezepfxvpusx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_l_lwHqnIvcNRLpnC4bZV1A_HMsz6Qll";

const { createClient } = window.supabase;
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

const $ = (id) => document.getElementById(id);

// Harus sama dengan batas di database (messages_content_check)
// dan atribut maxlength di index.html.
const MAX_MESSAGE_LENGTH = 20000;

// Ikon SVG (konstanta statis, bukan input pengguna).
const ICONS = {
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'
};

function svgIcon(name, size = 16) {
  const span = document.createElement("span");

  span.className = "icon";
  span.innerHTML =
    '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
    '" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    ICONS[name] + "</svg>";

  return span;
}

const screens = {
  loading: $("loading-screen"),
  setup: $("setup-screen"),
  chat: $("chat-screen")
};

let currentUser = null;
let currentProfile = null;
let activeConversationId = null;
let activeChannel = null;
let inboxChannel = null;
let searchTimer = null;
let toastTimer = null;
let inboxRefreshTimer = null;

// Pesan yang disembunyikan "untuk saya" pada percakapan aktif.
let hiddenMessageIds = new Set();

// Profil lawan chat pada percakapan yang sedang dibuka.
let activeProfile = null;
// Alias & pin milik saya: targetId -> { alias, pinned_at }
let chatPrefs = new Map();
// Blokir yang saya lakukan: targetId -> data blokir
let blocksByMe = new Map();
// Blokir yang menimpa saya: blockerId -> data blokir
let blocksOnMe = new Map();
let blockExpiryTimer = null;

// Status dibaca: kapan lawan chat terakhir membuka percakapan aktif.
let otherLastReadAt = null;
let readStateKnown = false;
let markReadTimer = null;

// ID pengguna yang memiliki Lencana Terverifikasi.
let verifiedUsers = new Set();

// Balas pesan: pesan yang sedang dibalas & cache pesan percakapan aktif.
let replyTarget = null;
let messageCache = new Map();

// Efek spotlight pada pesan yang ditekan lama.
let spotlightOverlay = null;
let spotlightBubble = null;
let spotlightSaved = null;
let spotlightOpenedAt = 0;
let spotlightClean = false;

// Indikator "sedang mengetik".
let typingStopTimer = null;
let typingHideTimer = null;
let lastTypingSentAt = 0;

const BLOCK_DURATIONS = [
  { label: "30 Detik", seconds: 30 },
  { label: "1 Menit", seconds: 60 },
  { label: "5 Menit", seconds: 300 },
  { label: "10 Menit", seconds: 600 },
  { label: "30 Menit", seconds: 1800 },
  { label: "1 Jam", seconds: 3600 },
  { label: "Permanen", seconds: null }
];

function scheduleInboxRefresh() {
  clearTimeout(inboxRefreshTimer);

  inboxRefreshTimer = setTimeout(() => {
    loadConversations();
  }, 200);
}


// ==========================================
// UTILITIES
// ==========================================

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle("hidden", key !== name);
  });
}

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    el.classList.remove("show");
  }, 2800);
}

function readableError(error) {
  const msg = error?.message || "Terjadi kesalahan.";

  if (
    msg.toLowerCase().includes("duplicate") ||
    msg.toLowerCase().includes("unique")
  ) {
    return "Username sudah digunakan. Coba username lain.";
  }

  return msg;
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit"
  });
}


// ==========================================
// AUTHENTICATION
// ==========================================

async function initialize() {
  try {
    const sessionResult = await db.auth.getSession();

    if (sessionResult.error) {
      throw sessionResult.error;
    }

    let session = sessionResult.data?.session ?? null;

    if (!session?.user) {
      const authResult = await db.auth.signInAnonymously();

      if (authResult.error) {
        throw authResult.error;
      }

      session = authResult.data?.session ?? null;

      if (!session?.user) {
        throw new Error("Anonymous session tidak tersedia.");
      }
    }

    currentUser = session.user;

    const { data: profile, error } = await db
      .from("profiles")
      .select("id, username")
      .eq("id", currentUser.id)
      .maybeSingle();

    if (error) throw error;

    if (!profile) {
      showScreen("setup");
      $("setup-error").textContent = "";
      $("username-input").focus();
      return;
    }

    currentProfile = profile;

    await enterChat();

  } catch (error) {
    console.error(error);

    currentUser = null;
    showScreen("setup");

    $("setup-error").textContent =
      "Gagal memulihkan sesi: " + readableError(error);
  }
}


// ==========================================
// USER REGISTRATION
// ==========================================

$("username-form").addEventListener("submit", async (event) => {
  event.preventDefault();

  const username = $("username-input").value.trim();
  const errorEl = $("setup-error");
  const button = event.submitter;

  errorEl.textContent = "";

  if (!currentUser?.id) {
    errorEl.textContent =
      "Sesi belum tersedia. Silakan refresh halaman.";

    return;
  }

  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    errorEl.textContent =
      "Username harus 3–20 karakter.";

    return;
  }

  button.disabled = true;

  try {
    const { data, error } = await db
      .from("profiles")
      .insert({
        id: currentUser.id,
        username
      })
      .select("id, username")
      .single();

    if (error) throw error;

    currentProfile = data;

    await enterChat();

  } catch (error) {
    errorEl.textContent = readableError(error);

  } finally {
    button.disabled = false;
  }
});


// ==========================================
// ENTER CHAT
// ==========================================

async function enterChat() {
  await loadVerifiedUsers([currentUser.id]);
  updateVerifiedUi();
  syncPushSubscription();

  showScreen("chat");

  await subscribeToInbox();

  await loadConversations();
}


// ==========================================
// REALTIME INBOX
// ==========================================

async function subscribeToInbox() {
  if (inboxChannel) {
    await db.removeChannel(inboxChannel);
    inboxChannel = null;
  }

  inboxChannel = db
    .channel("inbox-" + currentUser.id)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "conversation_members",
        filter: `user_id=eq.${currentUser.id}`
      },
      () => {
        // Small delay gives the database transaction time
        // to become visible to subsequent SELECT queries.
        scheduleInboxRefresh();
      }
    )
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "chat_events",
        filter: `recipient_id=eq.${currentUser.id}`
      },
      (payload) => {
        handleChatEvent(payload.new);
      }
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages" },
      () => {
        // Pesan baru (terkirim/diterima) -> pratinjau & jam di list ikut berubah.
        scheduleInboxRefresh();
      }
    )
    .on(
      "postgres_changes",
      { event: "DELETE", schema: "public", table: "messages" },
      () => {
        scheduleInboxRefresh();
      }
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "verified_users" },
      (payload) => {
        handleVerifiedChange(payload);
      }
    )
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR") {
        toast("Realtime inbox gagal terhubung.");
      }

      if (status === "SUBSCRIBED") {
        console.log("Realtime inbox connected.");
      }
    });
}


// ==========================================
// SEARCH USERS
// ==========================================

async function searchUsers(term) {
  const container = $("search-results");

  container.replaceChildren();

  if (term.length < 2) return;

  const { data, error } = await db
    .from("profiles")
    .select("id, username")
    .ilike("username", `${term}%`)
    .neq("id", currentUser.id)
    .order("username")
    .limit(12);

  if (error) {
    container.textContent = "Pencarian gagal.";
    console.error(error);
    return;
  }

  if (!data.length) {
    const empty = document.createElement("div");

    empty.className = "empty-hint muted";
    empty.textContent = "Username tidak ditemukan.";

    container.append(empty);
    return;
  }

  await loadVerifiedUsers(data.map((profile) => profile.id));

  data.forEach((profile) => {
    const button = document.createElement("button");

    button.className = "search-result";

    const name = document.createElement("span");
    name.textContent = "@" + profile.username;

    if (isVerified(profile.id)) {
      name.append(verifiedBadge(14));
    }

    const action = document.createElement("span");
    action.className = "start-label";
    action.textContent = "Chat";

    button.append(name, action);

    button.addEventListener("click", () => {
      openOrCreateConversation(profile);
    });

    container.append(button);
  });
}

$("search-input").addEventListener("input", (event) => {
  clearTimeout(searchTimer);

  const term = event.target.value.trim();

  searchTimer = setTimeout(() => {
    searchUsers(term);
  }, 250);
});


// ==========================================
// CREATE PRIVATE CONVERSATION
// ==========================================

async function openOrCreateConversation(profile) {
  try {
    const { data: conversationId, error } = await db.rpc(
      "create_direct_conversation",
      {
        target_user: profile.id
      }
    );

    if (error) throw error;

    $("search-input").value = "";
    $("search-results").replaceChildren();

    await loadConversations();

    await openConversation(conversationId, profile);

  } catch (error) {
    console.error(error);

    toast(
      "Tidak dapat membuka chat: " +
      readableError(error)
    );
  }
}


// ==========================================
// LOAD CONVERSATIONS
// ==========================================

async function loadConversations() {
  if (!currentUser?.id) return;

  const list = $("conversation-list");

  // Alias, pin, dan status blokir.
  await loadSocialState();

  const { data: memberships, error } = await db
    .from("conversation_members")
    .select("conversation_id")
    .eq("user_id", currentUser.id);

  if (error) {
    list.textContent = "Gagal memuat percakapan.";
    console.error(error);
    return;
  }

  if (!memberships.length) {
    renderEmptyConversations(list);
    return;
  }

  const ids = memberships.map(item => item.conversation_id);

  const { data: allMembers, error: membersError } = await db
    .from("conversation_members")
    .select("conversation_id, user_id")
    .in("conversation_id", ids);

  if (membersError) {
    list.textContent = "Gagal memuat anggota percakapan.";
    return;
  }

  // Chat yang pesan pertamanya belum dikirim: lawan bicara belum
  // jadi anggota, tapi tercatat di kolom pending_user_id.
  const { data: pendingRows, error: pendingError } = await db
    .from("conversations")
    .select("id, pending_user_id")
    .in("id", ids);

  if (pendingError) {
    console.warn("Kolom pending_user_id belum siap:", pendingError);
  }

  const pendingMap = new Map(
    (pendingRows || [])
      .filter(row => row.pending_user_id)
      .map(row => [row.id, row.pending_user_id])
  );

  const otherIds = [
    ...new Set([
      ...allMembers
        .filter(member => member.user_id !== currentUser.id)
        .map(member => member.user_id),
      ...pendingMap.values()
    ])
  ];

  if (!otherIds.length) {
    renderEmptyConversations(list);
    return;
  }

  await loadVerifiedUsers(otherIds);

  const { data: profiles, error: profilesError } = await db
    .from("profiles")
    .select("id, username")
    .in("id", otherIds);

  if (profilesError) {
    list.textContent = "Gagal memuat profil.";
    return;
  }

  const profileMap = new Map(
    profiles.map(profile => [profile.id, profile])
  );

  const conversationMap = new Map();

  allMembers.forEach(member => {
    if (member.user_id !== currentUser.id) {
      const profile = profileMap.get(member.user_id);

      if (profile) {
        conversationMap.set(member.conversation_id, profile);
      }
    }
  });

  // Percakapan pending: tampilkan profil target.
  pendingMap.forEach((userId, conversationId) => {
    const profile = profileMap.get(userId);

    if (profile && !conversationMap.has(conversationId)) {
      conversationMap.set(conversationId, profile);
    }
  });

  const entries = ids
    .map(id => ({ id, profile: conversationMap.get(id) }))
    .filter(entry => entry.profile);

  const lastMessages = await loadLastMessages(entries.map(e => e.id));
  const myReads = await loadMyReads(entries.map(e => e.id));

  const lastTime = (id) => {
    const last = lastMessages.get(id);

    return last ? new Date(last.created_at).getTime() : 0;
  };

  // Chat yang dipin di atas (urut waktu pin), sisanya urut pesan terbaru.
  entries.sort((a, b) => {
    const pinA = chatPrefs.get(a.profile.id)?.pinned_at;
    const pinB = chatPrefs.get(b.profile.id)?.pinned_at;

    if (pinA && pinB) return new Date(pinA) - new Date(pinB);
    if (pinA) return -1;
    if (pinB) return 1;

    return lastTime(b.id) - lastTime(a.id);
  });

  list.replaceChildren();

  if (!entries.length) {
    renderEmptyConversations(list);
    return;
  }

  entries.forEach(({ id, profile }) => {
    const last = lastMessages.get(id);

    list.append(
      buildConversationItem(id, profile, last, isUnread(id, last, myReads))
    );
  });
}

// Kapan terakhir saya membuka tiap percakapan (null = tabel belum siap).
async function loadMyReads(ids) {
  if (!ids.length) return new Map();

  const { data, error } = await db
    .from("conversation_reads")
    .select("conversation_id, last_read_at")
    .eq("user_id", currentUser.id)
    .in("conversation_id", ids);

  if (error) {
    console.warn("conversation_reads belum siap:", error);
    return null;
  }

  return new Map(
    data.map((row) => [
      row.conversation_id,
      new Date(row.last_read_at).getTime()
    ])
  );
}

// Percakapan yang sedang saya lihat sekarang di layar.
function isChatVisibleNow(conversationId) {
  return (
    conversationId === activeConversationId &&
    !document.hidden &&
    $("chat-screen").classList.contains("mobile-chat") &&
    !$("messages").classList.contains("blurred")
  );
}

// Belum dibaca = pesan terakhir dari lawan chat dan lebih baru dari
// terakhir kali saya membuka percakapan itu.
function isUnread(conversationId, lastMessage, myReads) {
  if (!myReads || !lastMessage) return false;
  if (lastMessage.sender_id === currentUser.id) return false;
  if (isChatVisibleNow(conversationId)) return false;

  const readAt = myReads.get(conversationId);

  return (
    readAt === undefined ||
    new Date(lastMessage.created_at).getTime() > readAt
  );
}

// Pesan terakhir tiap percakapan (melewati pesan yang saya hapus "untuk saya").
async function loadLastMessages(ids) {
  const results = await Promise.all(
    ids.map(async (id) => {
      const { data, error } = await db
        .from("messages")
        .select("id, sender_id, content, created_at")
        .eq("conversation_id", id)
        .order("created_at", { ascending: false })
        .limit(10);

      return [id, error ? [] : data];
    })
  );

  let hidden = new Set();

  if (ids.length) {
    const { data } = await db
      .from("message_hidden")
      .select("message_id")
      .eq("user_id", currentUser.id)
      .in("conversation_id", ids);

    hidden = new Set((data || []).map((row) => row.message_id));
  }

  const map = new Map();

  results.forEach(([id, rows]) => {
    const last = rows.find((row) => !hidden.has(row.id));

    if (last) map.set(id, last);
  });

  return map;
}

// Jam untuk hari ini, "Kemarin", nama hari (minggu ini), selain itu tanggal.
function formatListTime(value) {
  const date = new Date(value);
  const now = new Date();

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today - day) / 86400000);

  if (diffDays <= 0) {
    return date.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  if (diffDays === 1) return "Kemarin";

  if (diffDays < 7) {
    return date.toLocaleDateString("id-ID", { weekday: "long" });
  }

  return date.toLocaleDateString("id-ID", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit"
  });
}

function buildConversationItem(id, profile, lastMessage, unread = false) {
  const prefs = chatPrefs.get(profile.id);
  const blockedByMe = isBlockActive(blocksByMe.get(profile.id));

  // Penanda belum dibaca tidak ditampilkan pada chat yang diblokir.
  const showUnread =
    unread && !blockedByMe && !isBlockActive(blocksOnMe.get(profile.id));

  const button = document.createElement("button");

  button.className =
    "conversation-item" +
    (id === activeConversationId ? " selected" : "") +
    (blockedByMe ? " blocked" : "");

  const avatar = document.createElement("span");

  avatar.className = "avatar";
  avatar.textContent = profile.username.slice(0, 1).toUpperCase();

  const meta = document.createElement("span");
  meta.className = "conversation-meta";

  const name = document.createElement("span");
  name.className = "conversation-name";
  name.textContent = displayName(profile);

  if (blockedByMe) {
    name.append(" - Blokir ", svgIcon("ban", 15));
  }

  const top = document.createElement("span");
  top.className = "conversation-top";
  // Nama + lencana dibungkus agar lencana selalu menempel di belakang nama.
  const nameWrap = document.createElement("span");

  nameWrap.style.display = "flex";
  nameWrap.style.alignItems = "center";
  nameWrap.style.gap = "3px";
  nameWrap.style.minWidth = "0";
  nameWrap.style.flex = "0 1 auto";

  name.style.flex = "0 1 auto";
  name.style.minWidth = "0";

  nameWrap.append(name);

  if (isVerified(profile.id)) {
    nameWrap.append(verifiedBadge(15, 0));
  }

  top.append(nameWrap);

  // Jam pesan terakhir (waktu server).
  if (lastMessage && !blockedByMe) {
    const time = document.createElement("span");

    time.className = "conversation-time";
    time.style.marginLeft = "auto";
    time.style.paddingLeft = "8px";

    if (showUnread) {
      time.style.color = "var(--accent-text)";
      time.style.fontWeight = "600";
    }
    time.textContent = formatListTime(lastMessage.created_at);

    top.append(time);
  }

  meta.append(top);

  if (prefs?.alias) {
    const sub = document.createElement("span");

    sub.className = "conversation-sub";
    sub.textContent = "@" + profile.username;

    meta.append(sub);
  }

  // Baris bawah: pratinjau pesan terakhir + ikon pin.
  const bottom = document.createElement("span");
  bottom.className = "conversation-bottom";

  const preview = document.createElement("span");
  preview.className = "conversation-preview";

  if (blockedByMe) {
    preview.textContent = "";
  } else if (isBlockActive(blocksOnMe.get(profile.id))) {
    // Isi chat disembunyikan dari pihak yang diblokir.
    preview.textContent = "Obrolan diblokir";
    preview.classList.add("empty");
  } else if (lastMessage) {
    const text = String(lastMessage.content ?? "").replace(/\s+/g, " ").trim();

    preview.textContent =
      (lastMessage.sender_id === currentUser.id ? "Anda: " : "") + text;

    if (showUnread) {
      preview.style.color = "var(--text)";
      preview.style.fontWeight = "600";
    }
  } else {
    preview.textContent = "Belum ada pesan";
    preview.classList.add("empty");
  }

  bottom.append(preview);

  if (prefs?.pinned_at) {
    const pin = document.createElement("span");

    pin.className = "pin-badge";
    pin.append(svgIcon("pin", 15));

    bottom.append(pin);
  }

  // Titik hijau = ada pesan yang belum dibaca (tanpa jumlah).
  if (showUnread) {
    const dot = document.createElement("span");

    dot.className = "unread-dot";
    dot.title = "Pesan belum dibaca";
    dot.setAttribute("aria-label", "Pesan belum dibaca");
    dot.style.width = "10px";
    dot.style.height = "10px";
    dot.style.borderRadius = "50%";
    dot.style.background = "var(--green)";
    dot.style.flex = "0 0 auto";
    dot.style.marginLeft = "4px";

    bottom.append(dot);
  }

  meta.append(bottom);

  button.append(avatar, meta);

  // Dipasang sebelum listener klik supaya tekan lama tidak ikut membuka chat.
  attachLongPress(button, (x, y) => {
    openChatMenu(x, y, id, profile);
  });

  button.addEventListener("click", () => {
    openConversation(id, profile);
  });

  return button;
}

function renderEmptyConversations(list) {
  list.replaceChildren();

  const empty = document.createElement("p");

  empty.className = "muted empty-hint";
  empty.textContent =
    "Belum ada percakapan. Cari username untuk memulai.";

  list.append(empty);
}


// ==========================================
// OPEN CONVERSATION
// ==========================================

async function openConversation(conversationId, profile) {
  // Akun yang saya blokir tidak membuka chat, tapi menampilkan popup info.
  if (isBlockActive(blocksByMe.get(profile.id))) {
    showBlockInfoModal(conversationId, profile);
    return;
  }

  activeConversationId = conversationId;
  activeProfile = profile;
  clearReply();
  setTypingIndicator(false);

  renderActiveName();

  $("chat-placeholder").classList.add("hidden");
  $("active-chat").classList.remove("hidden");

  $("chat-screen").classList.add("mobile-chat");

  if (activeChannel) {
    await db.removeChannel(activeChannel);
    activeChannel = null;
  }

  await loadReadState();
  await loadMessages();
  applyChatBlockState();
  scheduleMarkRead();

  activeChannel = db
    .channel("messages-" + conversationId)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "messages",
        filter: `conversation_id=eq.${conversationId}`
      },
      (payload) => {
        appendMessage(payload.new);

        // Pesan dari lawan chat yang sedang saya lihat -> tandai dibaca.
        if (payload.new.sender_id !== currentUser.id) {
          setTypingIndicator(false);
          scheduleMarkRead();
        }
      }
    )
    .on(
      "postgres_changes",
      {
        event: "DELETE",
        schema: "public",
        table: "messages"
      },
      (payload) => {
        // Event DELETE tidak bisa difilter, jadi cukup hapus
        // dari layar kalau pesannya memang sedang tampil.
        removeMessageElement(payload.old?.id);
        markQuotesDeleted(payload.old?.id);

        if (replyTarget && replyTarget.id === payload.old?.id) {
          clearReply();
          toast("Pesan yang Anda balas telah dihapus.");
        }
      }
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "conversation_reads",
        filter: `conversation_id=eq.${conversationId}`
      },
      (payload) => {
        const row = payload.new;

        // Hanya peduli kapan LAWAN chat membaca.
        if (row && row.user_id && row.user_id !== currentUser.id) {
          otherLastReadAt = new Date(row.last_read_at).getTime();
          readStateKnown = true;
          updateReadStates();
        }
      }
    )
    .on("broadcast", { event: "typing" }, (payload) => {
      handleTyping(payload.payload);
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR") {
        toast("Koneksi realtime pesan bermasalah.");
      }

      if (status === "SUBSCRIBED") {
        console.log("Realtime messages connected.");
      }
    });

  await loadConversations();
  applyChatBlockState();
  renderActiveName();
}


// ==========================================
// LOAD MESSAGES
// ==========================================

async function loadMessages() {
  const box = $("messages");

  box.replaceChildren();

  const { data, error } = await db
    .from("messages")
    .select("*")
    .eq("conversation_id", activeConversationId)
    .order("created_at", {
      ascending: true
    })
    .limit(300);

  if (error) {
    toast("Gagal memuat pesan: " + readableError(error));
    return;
  }

  const { data: hiddenRows, error: hiddenError } = await db
    .from("message_hidden")
    .select("message_id")
    .eq("user_id", currentUser.id)
    .eq("conversation_id", activeConversationId);

  if (hiddenError) {
    console.warn("message_hidden belum siap:", hiddenError);
  }

  hiddenMessageIds = new Set(
    (hiddenRows || []).map((row) => row.message_id)
  );

  messageCache = new Map(data.map((message) => [message.id, message]));

  data.forEach(appendMessage);

  box.scrollTop = box.scrollHeight;
}


// ==========================================
// DISPLAY MESSAGE
// ==========================================

function appendMessage(message) {
  if (
    message.conversation_id &&
    message.conversation_id !== activeConversationId
  ) {
    return;
  }

  messageCache.set(message.id, message);

  if (hiddenMessageIds.has(message.id)) return;

  const box = $("messages");

  // Avoid duplicated messages from Realtime and local insert response.
  if (
    box.querySelector(
      `[data-message-id="${CSS.escape(message.id)}"]`
    )
  ) {
    return;
  }

  const bubble = document.createElement("div");

  bubble.className =
    "message" +
    (message.sender_id === currentUser.id ? " mine" : "");

  bubble.dataset.messageId = message.id;
  bubble.dataset.createdAt = String(
    new Date(message.created_at || Date.now()).getTime()
  );

  const content = document.createElement("div");
  content.className = "message-text";
  renderMessageText(content, String(message.content ?? ""));

  const time = document.createElement("span");

  time.className = "message-time";
  time.textContent = formatTime(message.created_at);

  // Kutipan pesan yang dibalas (di atas isi pesan).
  if (message.reply_to_id) {
    bubble.append(buildQuote(message.reply_to_id));
  }

  bubble.append(content, time);

  // Tekan lama = efek spotlight + menu. Seleksi teks bawaan dimatikan
  // supaya tidak bentrok (gunakan menu "Salin" untuk menyalin pesan).
  bubble.style.userSelect = "none";
  bubble.style.webkitUserSelect = "none";
  bubble.style.webkitTouchCallout = "none";

  attachLongPress(bubble, (x, y) => {
    if ($("messages").classList.contains("blurred")) return;

    navigator.vibrate?.(15);

  // Tekan lama = langsung masuk mode Spotlight (blur + emoji + menu).
    enterSpotlightMode(message, bubble);
  });

  bubble.addEventListener("click", (event) => {
    // Jangan ganggu user yang sedang menyeleksi teks.
    if (String(window.getSelection()).length > 0) return;
    if ($("messages").classList.contains("blurred")) return;

    event.stopPropagation();

    // Pesan sedang disorot: ketukan menutupnya.
    if (spotlightBubble) {
      closeAllMenus();
      return;
    }

    openMessageMenu(event, message, bubble);
  });

  box.append(bubble);
  applyReadState(bubble);

  box.scrollTop = box.scrollHeight;
}


// ==========================================
// SEND MESSAGE - INSTANT DISPLAY
// ==========================================

$("message-form").addEventListener("submit", async (event) => {
  event.preventDefault();

  const input = $("message-input");
  const content = input.value.trim();

  if (!content || !activeConversationId) return;

  // Beberapa keyboard HP bisa melewati maxlength, jadi dicek ulang di sini.
  if (content.length > MAX_MESSAGE_LENGTH) {
    toast(
      "Pesan terlalu panjang (" + content.length + "/" +
      MAX_MESSAGE_LENGTH + " karakter). Pecah jadi beberapa pesan."
    );
    return;
  }

  if (
    activeProfile &&
    (isBlockActive(blocksOnMe.get(activeProfile.id)) ||
     isBlockActive(blocksByMe.get(activeProfile.id)))
  ) {
    toast("Obrolan sedang diblokir.");
    return;
  }

  if (!currentUser?.id) {
    toast("Sesi pengguna tidak ditemukan.");
    return;
  }

  const button = $("message-form").querySelector(".send-button");

  button.disabled = true;

  try {
    const { data: savedMessage, error } = await db
      .from("messages")
      .insert({
        conversation_id: activeConversationId,
        sender_id: currentUser.id,
        content,
        ...(replyTarget ? { reply_to_id: replyTarget.id } : {})
      })
      .select("*")
      .single();

    if (error) throw error;

    // Immediately display the confirmed database response.
    // Realtime duplicate is prevented by appendMessage().
    appendMessage(savedMessage);
    clearReply();

    clearTimeout(typingStopTimer);
    sendTyping(false);
    lastTypingSentAt = 0;

    input.value = "";
    autoResizeInput();
    input.focus();

  } catch (error) {
    console.error("Send message error:", error);

    toast(
      "Pesan gagal dikirim: " +
      readableError(error)
    );

  } finally {
    button.disabled = false;
  }
});


// ==========================================
// MULTILINE INPUT
// ==========================================

const messageInput = $("message-input");

function autoResizeInput() {
  messageInput.style.height = "auto";
  messageInput.style.height =
    Math.min(messageInput.scrollHeight, 140) + "px";
}

messageInput.addEventListener("input", autoResizeInput);

messageInput.addEventListener("keydown", (event) => {
  const isTouchDevice =
    window.matchMedia("(pointer: coarse)").matches;

  // Desktop: Enter = kirim, Shift+Enter = baris baru.
  // HP/tablet: Enter = baris baru, kirim lewat tombol ➤.
  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    !isTouchDevice
  ) {
    event.preventDefault();
    $("message-form").requestSubmit();
  }
});


// ==========================================
// MENU (PESAN & LIST CHAT)
// ==========================================

const messageMenu = document.createElement("div");

messageMenu.className = "message-menu hidden";
document.body.append(messageMenu);

const chatMenu = document.createElement("div");

chatMenu.className = "message-menu hidden";
document.body.append(chatMenu);

function closeAllMenus(keepSpotlight = false) {
  [messageMenu, chatMenu].forEach((menu) => {
    menu.classList.add("hidden");
    menu.replaceChildren();
  });

  // Strict: fungsi ini juga dipakai sebagai event listener (argumen = Event).
  if (keepSpotlight !== true) removeSpotlight();
}

function closeMessageMenu() {
  closeAllMenus();
}

function addMenuItem(menu, label, handler, danger = false, keepSpotlight = false) {
  const button = document.createElement("button");

  button.type = "button";
  button.textContent = label;

  if (danger) button.classList.add("danger");

  button.addEventListener("click", async () => {
    closeAllMenus(keepSpotlight);
    await handler();
  });

  menu.append(button);
}

function positionMenu(menu, x, y) {
  menu.classList.remove("hidden");

  // Posisikan di dekat klik, tapi tetap di dalam layar.
  const rect = menu.getBoundingClientRect();
  const margin = 8;

  const left = Math.min(
    Math.max(margin, x),
    window.innerWidth - rect.width - margin
  );

  const top = Math.min(
    Math.max(margin, y),
    window.innerHeight - rect.height - margin
  );

  menu.style.left = left + "px";
  menu.style.top = top + "px";
}

function openMessageMenu(event, message, bubble = null) {
  const inSpotlight = Boolean(spotlightBubble);

  // Tutup menu lama, JANGAN sentuh spotlight yang sedang aktif.
  [messageMenu, chatMenu].forEach((menu) => {
    menu.classList.add("hidden");
    menu.replaceChildren();
  });

  addMenuItem(messageMenu, "Balas", () => setReplyTarget(message));
  addMenuItem(messageMenu, "Salin", () => copyMessage(message));

  // Opsi Spotlight hanya muncul saat BELUM di spotlight.
  if (!inSpotlight && bubble) {
    addMenuItem(
      messageMenu,
      "Spotlight Effect",
      () => enterSpotlightMode(message, bubble),
      false,
      true
    );
  }

  addMenuItem(
    messageMenu,
    "Hapus untuk saya",
    () => hideMessageForMe(message)
  );

  if (message.sender_id === currentUser.id) {
    addMenuItem(
      messageMenu,
      "Hapus untuk semua orang",
      () => deleteMessageForEveryone(message),
      true
    );
  }

  if (bubble) {
    positionMenuNear(
      messageMenu,
      bubble.getBoundingClientRect(),
      message.sender_id === currentUser.id
    );
  } else if (event) {
    positionMenu(messageMenu, event.clientX, event.clientY);
  }
}

document.addEventListener("click", (event) => {
  // composedPath() dihitung saat klik dimulai, jadi tetap benar walau tombol
  // menu sudah dilepas dari halaman oleh pengendalinya sendiri.
  const path = event.composedPath();

  if (!path.includes(messageMenu) && !path.includes(chatMenu)) {
    closeAllMenus();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closeAllMenus();
    closeModal();
  }
});

$("messages").addEventListener("scroll", closeAllMenus);
$("conversation-list").addEventListener("scroll", closeAllMenus);
window.addEventListener("resize", closeAllMenus);

function enterSpotlightMode(message, bubble) {
  try {
    showSpotlight(bubble);
    addSpotlightEmojiBar();

    requestAnimationFrame(() => {
      openMessageMenu({ clientX: 0, clientY: 0 }, message, bubble);
    });
  } catch (err) {
    console.error("enterSpotlightMode error:", err);
    toast("Error: " + (err?.message || "unknown"));
  }
}

function addSpotlightEmojiBar() {
  if (!spotlightOverlay || !spotlightBubble) return;

  const emojiBar = document.createElement("div");
  emojiBar.className = "spotlight-emoji-bar";

  emojiBar.addEventListener("click", (e) => e.stopPropagation());
  emojiBar.addEventListener("touchstart", (e) => e.stopPropagation(), {
    passive: true
  });

  const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

  EMOJIS.forEach((emoji) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "spotlight-emoji-btn";
    btn.textContent = emoji;

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigator.vibrate?.(15);
      toast(emoji + " Reaksi (demo)");
    });

    emojiBar.append(btn);
  });

  const plusBtn = document.createElement("button");
  plusBtn.type = "button";
  plusBtn.className = "spotlight-emoji-btn plus";
  plusBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" ' +
    'stroke="currentColor" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M12 5v14M5 12h14"/></svg>';

  plusBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    navigator.vibrate?.(10);
    toast("Pilih emoji lain (demo)");
  });

  emojiBar.append(plusBtn);
  spotlightOverlay.append(emojiBar);

  requestAnimationFrame(() => {
    if (!spotlightBubble) return;

    const rect = spotlightBubble.getBoundingClientRect();
    const barW = emojiBar.offsetWidth;
    const barH = emojiBar.offsetHeight;
    const margin = 8;

    let left = rect.left + rect.width / 2 - barW / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - barW - margin));

    let top = rect.top - barH - 12;
    if (top < margin) top = rect.bottom + 12;

    emojiBar.style.left = left + "px";
    emojiBar.style.top = top + "px";

    requestAnimationFrame(() => emojiBar.classList.add("visible"));
  });
}

function removeMessageElement(messageId) {
  if (!messageId) return;

  $("messages")
    .querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
    ?.remove();
}

async function copyMessage(message) {
  const text = String(message.content ?? "");

  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Fallback untuk browser/konteks yang tidak mengizinkan clipboard API.
    const area = document.createElement("textarea");

    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";

    document.body.append(area);
    area.select();

    const ok = document.execCommand("copy");

    area.remove();

    if (!ok) {
      toast("Gagal menyalin pesan.");
      return;
    }
  }

  toast("Pesan disalin.");
}

async function hideMessageForMe(message) {
  try {
    const { error } = await db.from("message_hidden").insert({
      user_id: currentUser.id,
      message_id: message.id,
      conversation_id: message.conversation_id || activeConversationId
    });

    if (error) throw error;

    hiddenMessageIds.add(message.id);
    removeMessageElement(message.id);
    scheduleInboxRefresh();

  } catch (error) {
    console.error(error);
    toast("Gagal menghapus pesan: " + readableError(error));
  }
}

async function deleteMessageForEveryone(message) {
  const confirmed = window.confirm(
    "Hapus pesan ini untuk semua orang?"
  );

  if (!confirmed) return;

  try {
    const { data, error } = await db
      .from("messages")
      .delete()
      .eq("id", message.id)
      .eq("sender_id", currentUser.id)
      .select("id");

    if (error) throw error;

    if (!data?.length) {
      throw new Error("Pesan tidak dapat dihapus.");
    }

    removeMessageElement(message.id);
    markQuotesDeleted(message.id);

    if (replyTarget && replyTarget.id === message.id) clearReply();
    scheduleInboxRefresh();

  } catch (error) {
    console.error(error);
    toast("Gagal menghapus pesan: " + readableError(error));
  }
}


// ==========================================
// MODAL / POPUP
// ==========================================

function closeModal() {
  document.querySelector(".modal-overlay")?.remove();
}

function openModal({ title, text, content, actions = [] }) {
  closeModal();

  const overlay = document.createElement("div");

  overlay.className = "modal-overlay";

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeModal();
  });

  const box = document.createElement("div");

  box.className = "modal";

  const heading = document.createElement("h3");

  heading.textContent = title;
  box.append(heading);

  if (text) {
    const paragraph = document.createElement("p");

    paragraph.textContent = text;
    box.append(paragraph);
  }

  if (content) box.append(content);

  const actionBox = document.createElement("div");

  actionBox.className = "modal-actions";

  actions.forEach((action) => {
    const button = document.createElement("button");

    button.type = "button";
    button.textContent = action.label;

    if (action.kind) button.classList.add(action.kind);

    button.addEventListener("click", async () => {
      // keepOpen: popup tetap terbuka (mis. untuk menampilkan error).
      if (!action.keepOpen) closeModal();

      if (action.onClick) await action.onClick();
    });

    actionBox.append(button);
  });

  box.append(actionBox);
  overlay.append(box);
  document.body.append(overlay);

  return overlay;
}


// ==========================================
// HELPER: NAMA, BLOKIR, WAKTU
// ==========================================

function displayName(profile) {
  const alias = chatPrefs.get(profile.id)?.alias;

  return alias ? alias : "@" + profile.username;
}

function isBlockActive(block) {
  if (!block) return false;

  return !block.expires_at || new Date(block.expires_at) > new Date();
}

function formatDateTime(value) {
  return new Date(value).toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function durationLabel(block) {
  if (block.duration_seconds == null) return "Permanen";

  const found = BLOCK_DURATIONS.find(
    (item) => item.seconds === block.duration_seconds
  );

  return found ? found.label : block.duration_seconds + " Detik";
}

function addInfoRow(container, label, value) {
  const row = document.createElement("div");

  const left = document.createElement("span");
  left.textContent = label;

  const right = document.createElement("span");
  right.textContent = value;

  row.append(left, right);
  container.append(row);
}


// ==========================================
// ALIAS, PIN & STATUS BLOKIR (DARI DATABASE)
// ==========================================

async function loadSocialState() {
  const [prefsResult, blocksResult] = await Promise.all([
    db
      .from("chat_prefs")
      .select("target_id, alias, pinned_at")
      .eq("user_id", currentUser.id),
    db
      .from("user_blocks")
      .select(
        "blocker_id, blocked_id, started_at, duration_seconds, expires_at"
      )
  ]);

  if (prefsResult.error) {
    console.warn("chat_prefs belum siap:", prefsResult.error);
  } else {
    chatPrefs = new Map(
      prefsResult.data.map((row) => [row.target_id, row])
    );
  }

  if (blocksResult.error) {
    console.warn("user_blocks belum siap:", blocksResult.error);
  } else {
    blocksByMe = new Map();
    blocksOnMe = new Map();

    blocksResult.data.forEach((block) => {
      if (block.blocker_id === currentUser.id) {
        blocksByMe.set(block.blocked_id, block);
      } else if (block.blocked_id === currentUser.id) {
        blocksOnMe.set(block.blocker_id, block);
      }
    });
  }

  scheduleBlockExpiryRefresh();
}

// Saat blokir sementara berakhir, tampilan diperbarui otomatis.
function scheduleBlockExpiryRefresh() {
  clearTimeout(blockExpiryTimer);

  const now = Date.now();

  const times = [...blocksByMe.values(), ...blocksOnMe.values()]
    .filter((block) => block.expires_at)
    .map((block) => new Date(block.expires_at).getTime())
    .filter((time) => time > now);

  if (!times.length) return;

  const delay = Math.min(Math.min(...times) - now + 500, 2147483000);

  blockExpiryTimer = setTimeout(async () => {
    await loadConversations();
    applyChatBlockState();
  }, delay);
}


// ==========================================
// TAMPILAN CHAT SAAT DIBLOKIR
// ==========================================

function applyChatBlockState() {
  const banner = $("block-banner");
  const box = $("messages");
  const input = $("message-input");
  const sendButton = $("message-form").querySelector(".send-button");

  const reset = () => {
    banner.classList.add("hidden");
    banner.replaceChildren();
    box.classList.remove("blurred");
    input.disabled = false;
    sendButton.disabled = false;
    input.placeholder = "Tulis pesan...";
  };

  if (!activeConversationId || !activeProfile) {
    reset();
    return;
  }

  // Saya yang memblokir: chat tidak bisa dibuka.
  if (isBlockActive(blocksByMe.get(activeProfile.id))) {
    closeActiveChat();
    return;
  }

  const block = blocksOnMe.get(activeProfile.id);

  if (!isBlockActive(block)) {
    reset();
    return;
  }

  // Saya yang diblokir: tampilkan info, isi chat diburamkan.
  banner.replaceChildren();

  const title = document.createElement("strong");

  title.append(
    svgIcon("ban", 16),
    " Anda diblokir oleh " + displayName(activeProfile)
  );

  const line = document.createElement("div");

  line.textContent =
    "Dimulai: " + formatDateTime(block.started_at) +
    " · Durasi: " + durationLabel(block);

  banner.append(title, line);

  if (block.expires_at) {
    const end = document.createElement("div");

    end.textContent = "Berakhir: " + formatDateTime(block.expires_at);
    banner.append(end);
  }

  banner.classList.remove("hidden");
  box.classList.add("blurred");

  input.disabled = true;
  sendButton.disabled = true;
  input.placeholder = "Obrolan sedang diblokir";
  clearReply();

  closeAllMenus();
}

async function closeActiveChat() {
  if (activeChannel) {
    await db.removeChannel(activeChannel);
    activeChannel = null;
  }

  activeConversationId = null;
  activeProfile = null;
  hiddenMessageIds = new Set();
  otherLastReadAt = null;
  readStateKnown = false;
  clearTimeout(markReadTimer);
  clearReply();
  messageCache = new Map();
  setTypingIndicator(false);

  $("messages").replaceChildren();
  $("active-chat").classList.add("hidden");
  $("chat-placeholder").classList.remove("hidden");
  $("chat-screen").classList.remove("mobile-chat");

  applyChatBlockState();
}


// ==========================================
// EVENT REALTIME DARI LAWAN CHAT
// ==========================================

async function handleChatEvent(event) {
  try {
    if (
      event.kind === "deleted" &&
      event.conversation_id === activeConversationId
    ) {
      await closeActiveChat();
      toast("Obrolan dihapus oleh lawan chat.");
    }

    await loadConversations();

    if (
      event.kind === "cleared" &&
      event.conversation_id === activeConversationId
    ) {
      await loadMessages();
    }

    applyChatBlockState();

  } catch (error) {
    console.error("Chat event error:", error);
  }
}


// ==========================================
// TEKAN LAMA PADA LIST CHAT
// ==========================================

function attachLongPress(element, handler) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let fired = false;
  let lastTouchAt = 0;

  element.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];

      startX = touch.clientX;
      startY = touch.clientY;
      fired = false;
      lastTouchAt = Date.now();

      clearTimeout(timer);

      timer = setTimeout(() => {
        fired = true;
        handler(startX, startY);
      }, 550);
    },
    { passive: true }
  );

  element.addEventListener(
    "touchmove",
    (event) => {
      const touch = event.touches[0];

      if (
        Math.abs(touch.clientX - startX) > 10 ||
        Math.abs(touch.clientY - startY) > 10
      ) {
        clearTimeout(timer);
      }
    },
    { passive: true }
  );

  ["touchend", "touchcancel"].forEach((name) => {
    element.addEventListener(name, () => clearTimeout(timer));
  });

  // Mouse: klik kanan. Android juga memicu contextmenu saat tekan lama.
  element.addEventListener("mousedown", () => {
    if (Date.now() - lastTouchAt > 1000) fired = false;
  });

  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();

    if (!fired) {
      fired = true;
      handler(event.clientX, event.clientY);
    }
  });

  // Tekan lama tidak boleh ikut dianggap klik biasa.
  element.addEventListener(
    "click",
    (event) => {
      if (fired) {
        fired = false;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
}

function openChatMenu(x, y, conversationId, profile) {
  closeAllMenus();

  const blocked = isBlockActive(blocksByMe.get(profile.id));
  const pinned = Boolean(chatPrefs.get(profile.id)?.pinned_at);

  addMenuItem(
    chatMenu,
    "Hapus Obrolan",
    () => confirmDeleteConversation(conversationId, profile),
    true
  );

  addMenuItem(
    chatMenu,
    "Bersihkan Obrolan",
    () => confirmClearConversation(conversationId, profile),
    true
  );

  if (blocked) {
    addMenuItem(chatMenu, "Buka Blokir", () => unblockUser(profile));
  } else {
    addMenuItem(chatMenu, "Blokir", () => openBlockDurationModal(profile));
  }

  addMenuItem(chatMenu, "Alias Nama", () => openAliasModal(profile));

  addMenuItem(
    chatMenu,
    pinned ? "Lepas Pin" : "Pin",
    () => setPin(profile, !pinned)
  );

  positionMenu(chatMenu, x, y);
}


// ==========================================
// HAPUS & BERSIHKAN OBROLAN
// ==========================================

function confirmDeleteConversation(conversationId, profile) {
  openModal({
    title: "Hapus Obrolan",
    text:
      "Obrolan dengan " + displayName(profile) +
      " akan hilang dari list chat KEDUA pihak, beserta seluruh pesannya. " +
      "Tindakan ini tidak bisa dibatalkan.",
    actions: [
      {
        label: "Hapus",
        kind: "danger",
        onClick: () => deleteConversation(conversationId)
      },
      { label: "Batal", kind: "ghost" }
    ]
  });
}

async function deleteConversation(conversationId) {
  try {
    const { error } = await db.rpc("delete_conversation", {
      conv: conversationId
    });

    if (error) throw error;

    if (activeConversationId === conversationId) {
      await closeActiveChat();
    }

    await loadConversations();

    toast("Obrolan dihapus.");

  } catch (error) {
    console.error(error);
    toast("Gagal menghapus obrolan: " + readableError(error));
  }
}

function confirmClearConversation(conversationId, profile) {
  openModal({
    title: "Bersihkan Obrolan",
    text:
      "Seluruh isi percakapan dengan " + displayName(profile) +
      " akan dihapus untuk KEDUA pihak. Tindakan ini tidak bisa dibatalkan.",
    actions: [
      {
        label: "Bersihkan",
        kind: "danger",
        onClick: () => clearConversation(conversationId)
      },
      { label: "Batal", kind: "ghost" }
    ]
  });
}

async function clearConversation(conversationId) {
  try {
    const { error } = await db.rpc("clear_conversation", {
      conv: conversationId
    });

    if (error) throw error;

    if (activeConversationId === conversationId) {
      await loadMessages();
    }

    toast("Obrolan dibersihkan.");

  } catch (error) {
    console.error(error);
    toast("Gagal membersihkan obrolan: " + readableError(error));
  }
}


// ==========================================
// BLOKIR
// ==========================================

function openBlockDurationModal(profile) {
  const grid = document.createElement("div");

  grid.className = "modal-options";

  BLOCK_DURATIONS.forEach((item) => {
    const button = document.createElement("button");

    button.type = "button";
    button.className = "modal-option";
    button.textContent = item.label;

    button.addEventListener("click", () => {
      closeModal();
      blockUser(profile, item.seconds);
    });

    grid.append(button);
  });

  openModal({
    title: "Blokir " + displayName(profile),
    text:
      "Pilih durasi blokir. Selama diblokir, kedua pihak tidak bisa " +
      "saling mengirim pesan.",
    content: grid,
    actions: [{ label: "Batal", kind: "ghost" }]
  });
}

async function blockUser(profile, seconds) {
  try {
    const { error } = await db.rpc("block_user", {
      target: profile.id,
      seconds
    });

    if (error) throw error;

    if (activeProfile?.id === profile.id) {
      await closeActiveChat();
    }

    await loadConversations();

    toast(displayName(profile) + " diblokir.");

  } catch (error) {
    console.error(error);
    toast("Gagal memblokir: " + readableError(error));
  }
}

async function unblockUser(profile) {
  try {
    const { error } = await db.rpc("unblock_user", {
      target: profile.id
    });

    if (error) throw error;

    await loadConversations();

    toast("Blokir " + displayName(profile) + " dibuka.");

  } catch (error) {
    console.error(error);
    toast("Gagal membuka blokir: " + readableError(error));
  }
}

function showBlockInfoModal(conversationId, profile) {
  const block = blocksByMe.get(profile.id);

  const info = document.createElement("div");

  info.className = "modal-info";

  addInfoRow(info, "Dimulai", formatDateTime(block.started_at));
  addInfoRow(info, "Durasi", durationLabel(block));

  if (block.expires_at) {
    addInfoRow(info, "Berakhir", formatDateTime(block.expires_at));
  }

  openModal({
    title: displayName(profile) + " - Blokir",
    content: info,
    actions: [
      {
        label: "Buka Blokir",
        kind: "primary",
        onClick: () => unblockUser(profile)
      },
      {
        label: "Hapus Obrolan",
        kind: "danger",
        onClick: () => confirmDeleteConversation(conversationId, profile)
      },
      { label: "Kembali", kind: "ghost" }
    ]
  });
}


// ==========================================
// ALIAS NAMA
// ==========================================

function openAliasModal(profile) {
  const currentAlias = chatPrefs.get(profile.id)?.alias || "";

  const input = document.createElement("input");

  input.type = "text";
  input.maxLength = 30;
  input.placeholder = "Alias untuk @" + profile.username;
  input.value = currentAlias;

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      closeModal();
      saveAlias(profile, input.value);
    }
  });

  const actions = [
    {
      label: "Simpan",
      kind: "primary",
      onClick: () => saveAlias(profile, input.value)
    }
  ];

  if (currentAlias) {
    actions.push({
      label: "Hapus Alias",
      kind: "danger",
      onClick: () => saveAlias(profile, "")
    });
  }

  actions.push({ label: "Batal", kind: "ghost" });

  openModal({
    title: "Alias Nama",
    text:
      "Nama ini hanya terlihat oleh Anda. Username asli: @" +
      profile.username,
    content: input,
    actions
  });

  setTimeout(() => input.focus(), 0);
}

async function saveAlias(profile, value) {
  try {
    const { error } = await db.rpc("set_chat_alias", {
      target: profile.id,
      new_alias: value
    });

    if (error) throw error;

    await loadConversations();

    if (activeProfile?.id === profile.id) {
      renderActiveName();
    }

    toast(value.trim() ? "Alias disimpan." : "Alias dihapus.");

  } catch (error) {
    console.error(error);
    toast("Gagal menyimpan alias: " + readableError(error));
  }
}


// ==========================================
// PIN (MAKSIMAL 5)
// ==========================================

async function setPin(profile, pin) {
  try {
    const { error } = await db.rpc("set_chat_pin", {
      target: profile.id,
      pin
    });

    if (error) throw error;

    await loadConversations();

    toast(pin ? "Chat dipin." : "Pin dilepas.");

  } catch (error) {
    console.error(error);
    toast(readableError(error));
  }
}


// ==========================================
// STATUS PESAN DIBACA
// ==========================================

// Ambil kapan lawan chat terakhir membuka percakapan ini.
async function loadReadState() {
  otherLastReadAt = null;
  readStateKnown = false;

  if (!activeConversationId) return;

  const { data, error } = await db
    .from("conversation_reads")
    .select("last_read_at")
    .eq("conversation_id", activeConversationId)
    .neq("user_id", currentUser.id)
    .maybeSingle();

  if (error) {
    // Tabel belum ada: jangan menandai apa pun sebagai "belum dibaca".
    console.warn("conversation_reads belum siap:", error);
    return;
  }

  otherLastReadAt = data?.last_read_at
    ? new Date(data.last_read_at).getTime()
    : null;

  readStateKnown = true;
}

// Pesan saya yang dikirim setelah lawan chat terakhir membuka chat = belum dibaca.
function applyReadState(bubble) {
  if (!bubble.classList.contains("mine")) return;

  const createdAt = Number(bubble.dataset.createdAt);

  const unread =
    readStateKnown &&
    (otherLastReadAt === null || createdAt > otherLastReadAt);

  bubble.classList.toggle("unread", unread);
}

function updateReadStates() {
  $("messages")
    .querySelectorAll(".message.mine")
    .forEach(applyReadState);
}

// Tandai percakapan sebagai sudah saya baca (hanya jika benar-benar terlihat).
function scheduleMarkRead() {
  clearTimeout(markReadTimer);

  markReadTimer = setTimeout(markConversationRead, 300);
}

async function markConversationRead() {
  if (!activeConversationId || document.hidden) return;

  // Chat tertutup (kembali ke list di HP) atau diburamkan karena blokir.
  if (!$("chat-screen").classList.contains("mobile-chat")) return;
  if ($("messages").classList.contains("blurred")) return;

  const { error } = await db.rpc("mark_conversation_read", {
    conv: activeConversationId
  });

  if (error) {
    console.warn("Gagal menandai dibaca:", error);
    return;
  }

  // Titik hijau di list chat ikut hilang.
  scheduleInboxRefresh();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) scheduleMarkRead();
});

window.addEventListener("focus", scheduleMarkRead);


// ==========================================
// LENCANA TERVERIFIKASI
// ==========================================

function isVerified(userId) {
  return verifiedUsers.has(userId);
}

// Ikon lencana biru (konstanta statis, bukan input pengguna).
function verifiedBadge(size = 16, marginLeft = 3) {
  const span = document.createElement("span");

  span.className = "verified-badge";
  span.title = "Akun terverifikasi";

  // Gaya langsung di elemen supaya tidak tertimpa aturan CSS lain.
  span.style.display = "inline-flex";
  span.style.verticalAlign = "-3px";
  span.style.flex = "0 0 auto";
  span.style.marginLeft = marginLeft + "px";
  span.innerHTML =
    '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
    '" role="img" aria-label="Terverifikasi">' +
    '<path fill="#1d9bf0" d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/>' +
    '<path fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" ' +
    'stroke-linejoin="round" d="m9 12 2 2 4-4"/></svg>';

  return span;
}

// Ambil status verifikasi untuk daftar ID (menggantikan status lama).
async function loadVerifiedUsers(ids) {
  const unique = [...new Set(ids)].filter(Boolean);

  if (!unique.length) return;

  const { data, error } = await db
    .from("verified_users")
    .select("user_id")
    .in("user_id", unique);

  if (error) {
    console.warn("verified_users belum siap:", error);
    return;
  }

  unique.forEach((id) => verifiedUsers.delete(id));
  data.forEach((row) => verifiedUsers.add(row.user_id));
}

function renderMyUsername() {
  const element = $("my-username");

  if (!element || !currentProfile) return;

  element.textContent = "@" + currentProfile.username;

  if (isVerified(currentUser.id)) {
    element.append(verifiedBadge(14));
  }
}

function renderActiveName() {
  const element = $("active-username");

  if (!element || !activeProfile) return;

  element.textContent = displayName(activeProfile);

  if (isVerified(activeProfile.id)) {
    element.append(verifiedBadge(16));
  }
}

// Ikon di pojok kanan atas: warna normal -> biru setelah terverifikasi.
function updateVerifiedUi() {
  const button = $("verify-button");

  if (button && currentUser) {
    const verified = isVerified(currentUser.id);

    button.classList.toggle("verified", verified);

    button.title = verified
      ? "Akun terverifikasi"
      : "Klaim Lencana Terverifikasi";
  }

  renderMyUsername();
  renderActiveName();
}

// Perubahan lencana dari realtime (klaim baru / dicabut admin).
function handleVerifiedChange(payload) {
  const row = payload.eventType === "DELETE" ? payload.old : payload.new;

  if (!row?.user_id) return;

  if (payload.eventType === "DELETE") {
    verifiedUsers.delete(row.user_id);
  } else {
    verifiedUsers.add(row.user_id);
  }

  updateVerifiedUi();
  scheduleInboxRefresh();
}

function formatBadgeCode(value) {
  const clean = value
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 20);

  return clean.match(/.{1,5}/g)?.join("-") ?? "";
}

function openBadgeModal() {
  // Sudah terverifikasi: hanya tampilkan info.
  if (isVerified(currentUser.id)) {
    const holder = document.createElement("div");

    holder.style.display = "grid";
    holder.style.placeItems = "center";
    holder.style.padding = "6px 0";
    holder.append(verifiedBadge(64));

    openModal({
      title: "Akun Terverifikasi",
      text: "Akun Anda sudah memiliki Lencana Terverifikasi.",
      content: holder,
      actions: [{ label: "Tutup", kind: "ghost" }]
    });

    return;
  }

  const input = document.createElement("input");

  input.type = "text";
  input.maxLength = 30;
  input.placeholder = "XXXXX-XXXXX-XXXXX-XXXXX";
  input.autocomplete = "off";
  input.autocapitalize = "characters";
  input.spellcheck = false;
  input.style.letterSpacing = "1px";
  input.style.textAlign = "center";

  input.addEventListener("input", () => {
    input.value = formatBadgeCode(input.value);
  });

  const error = document.createElement("p");

  error.className = "error-message";

  const wrapper = document.createElement("div");

  wrapper.style.display = "grid";
  wrapper.style.gap = "6px";
  wrapper.append(input, error);

  let saving = false;

  const claim = async () => {
    if (saving) return;

    const code = input.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

    error.textContent = "";

    if (code.length !== 20) {
      error.textContent = "Kode harus 20 karakter.";
      return;
    }

    saving = true;

    try {
      const { error: claimError } = await db.rpc("claim_verified_badge", {
        code
      });

      if (claimError) throw claimError;

      verifiedUsers.add(currentUser.id);

      closeModal();
      updateVerifiedUi();
      toast("Selamat! Akun Anda kini terverifikasi.");

    } catch (err) {
      console.error(err);
      error.textContent = err?.message || "Terjadi kesalahan.";

    } finally {
      saving = false;
    }
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      claim();
    }
  });

  openModal({
    title: "Klaim Lencana Terverifikasi",
    text:
      "Masukkan kode lisensi dari admin. Setiap kode hanya bisa " +
      "digunakan satu kali.",
    content: wrapper,
    actions: [
      { label: "Klaim", kind: "primary", keepOpen: true, onClick: claim },
      { label: "Batal", kind: "ghost" }
    ]
  });

  setTimeout(() => input.focus(), 0);
}

$("verify-button")?.addEventListener("click", openBadgeModal);


// ==========================================
// NOTIFIKASI PUSH (WEB PUSH)
// ==========================================

// Kunci publik VAPID (aman dibagikan). Pasangannya ada di secret Edge Function.
const VAPID_PUBLIC_KEY =
  "BD4LAosQnD6ac1vzzddXKEYMdKjwxMB0lFhgdNz4ASRvPSFwuK6bFsbPEhvBOydIkREJ5aCJAOK7M0v_1fNpZJE";

const pushSupported =
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const isStandalone =
  window.matchMedia("(display-mode: standalone)").matches ||
  window.navigator.standalone === true;

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);

  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const raw = atob(base64);

  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  try {
    await navigator.serviceWorker.register("sw.js");
  } catch (error) {
    console.warn("Service worker gagal didaftarkan:", error);
  }
}

registerServiceWorker();

async function getPushSubscription() {
  if (!pushSupported) return null;

  const registration = await navigator.serviceWorker.getRegistration();

  return registration ? registration.pushManager.getSubscription() : null;
}

async function savePushSubscription(subscription) {
  const json = subscription.toJSON();

  const { error } = await db.rpc("save_push_subscription", {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_user_agent: navigator.userAgent
  });

  if (error) throw error;
}

// Tombol lonceng: hijau saat notifikasi aktif.
async function updateNotifyUi() {
  const button = $("notify-button");

  if (!button) return;

  let active = false;

  if (pushSupported && Notification.permission === "granted") {
    active = Boolean(await getPushSubscription());
  }

  button.style.color = active ? "var(--accent-text)" : "";

  button.title = active
    ? "Notifikasi aktif"
    : "Aktifkan notifikasi pesan baru";
}

// Dipanggil saat masuk: pastikan langganan perangkat ini terdaftar di akun aktif.
async function syncPushSubscription() {
  try {
    if (pushSupported && Notification.permission === "granted") {
      await navigator.serviceWorker.ready;

      const subscription = await getPushSubscription();

      if (subscription) await savePushSubscription(subscription);
    }
  } catch (error) {
    console.warn("Sinkron push gagal:", error);
  }

  updateNotifyUi();
}

// Batas waktu agar proses tidak menggantung tanpa kabar.
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => {
        const error = new Error("Service worker belum aktif.");

        error.name = "ServiceWorkerTimeout";
        reject(error);
      }, ms);
    })
  ]);
}

// Ubah error teknis menjadi penjelasan yang bisa dipahami + langkah perbaikan.
function describePushError(error, stage) {
  const name = error?.name || "Error";
  const message = String(error?.message || "");
  const lower = message.toLowerCase();

  if (stage === "simpan") {
    return {
      title: "Gagal menyimpan ke server",
      text:
        "Notifikasi sudah terdaftar di browser, tetapi gagal disimpan di " +
        "server Supabase.",
      tips: [
        "Pastikan SQL migrasi_push.sql sudah dijalankan di Supabase.",
        "Pastikan koneksi internet stabil, lalu coba lagi."
      ]
    };
  }

  if (name === "OfflineError" || !navigator.onLine) {
    return {
      title: "Tidak ada koneksi internet",
      text: "Notifikasi butuh internet untuk mendaftar ke layanan push.",
      tips: ["Sambungkan ke Wi-Fi atau data seluler, lalu coba lagi."]
    };
  }

  if (name === "NotAllowedError") {
    return {
      title: "Izin notifikasi ditolak",
      text: "Browser menolak izin notifikasi untuk situs ini.",
      tips: [
        "Ketuk ikon gembok di address bar > Izin > Notifikasi > Izinkan.",
        "Pastikan notifikasi untuk browser tidak dimatikan di pengaturan HP.",
        "Jangan memakai tab penyamaran (incognito)."
      ]
    };
  }

  if (name === "ServiceWorkerTimeout" || stage === "sw") {
    return {
      title: "Service worker belum aktif",
      text:
        "File sw.js belum berjalan, jadi pendaftaran notifikasi tidak bisa " +
        "dilanjutkan.",
      tips: [
        "Muat ulang halaman, lalu coba lagi.",
        "Pastikan sw.js ada di folder yang sama dengan index.html.",
        "Web harus dibuka lewat HTTPS (alamat github.io)."
      ]
    };
  }

  if (name === "AbortError" || lower.includes("push service")) {
    return {
      title: "Layanan push tidak bisa dihubungi",
      text:
        "Browser gagal mendaftar ke layanan push bawaan (di Chrome: milik " +
        "Google). Ini masalah di perangkat atau jaringan, bukan di web ini.",
      tips: [
        "Matikan VPN dan DNS pribadi (Private DNS), lalu coba pindah antara " +
          "Wi-Fi dan data seluler.",
        "Pastikan Google Play Services ada dan sudah diperbarui di Play Store.",
        "Pastikan tanggal dan jam HP diatur otomatis.",
        "Di Brave: aktifkan \"Gunakan layanan Google untuk pesan push\" di " +
          "pengaturan Privasi.",
        "Jangan batasi baterai/data latar belakang untuk Chrome dan Google " +
          "Play Services.",
        "Ketuk ikon gembok > Pengaturan situs > Hapus & reset, lalu muat " +
          "ulang dan coba lagi.",
        "HP tanpa layanan Google: coba Firefox untuk Android."
      ]
    };
  }

  if (name === "InvalidStateError") {
    return {
      title: "Langganan lama bermasalah",
      text: "Ada data langganan lama yang bentrok dengan yang baru.",
      tips: [
        "Ketuk ikon gembok > Pengaturan situs > Hapus & reset, lalu muat " +
          "ulang dan coba lagi."
      ]
    };
  }

  if (name === "NotSupportedError") {
    return {
      title: "Browser tidak mendukung",
      text: "Browser atau perangkat ini tidak mendukung notifikasi push.",
      tips: ["Coba Chrome, Edge, atau Firefox versi terbaru."]
    };
  }

  if (name === "SecurityError") {
    return {
      title: "Koneksi tidak aman",
      text: "Notifikasi hanya bisa dipakai di situs HTTPS.",
      tips: ["Buka web lewat alamat https:// (github.io)."]
    };
  }

  return {
    title: "Gagal mengaktifkan notifikasi",
    text: "Terjadi kesalahan yang belum dikenali.",
    tips: ["Muat ulang halaman lalu coba lagi."]
  };
}

function showPushError(error, stage) {
  const info = describePushError(error, stage);

  const content = document.createElement("div");

  content.style.display = "grid";
  content.style.gap = "10px";

  const list = document.createElement("ul");

  list.style.margin = "0";
  list.style.paddingLeft = "18px";
  list.style.fontSize = "14px";
  list.style.display = "grid";
  list.style.gap = "6px";

  info.tips.forEach((tip) => {
    const item = document.createElement("li");

    item.textContent = tip;
    list.append(item);
  });

  const detail = document.createElement("p");

  detail.style.fontSize = "12px";
  detail.textContent =
    "Detail teknis: " + (error?.name || "Error") + " - " +
    (error?.message || "tanpa pesan");

  content.append(list, detail);

  openModal({
    title: info.title,
    text: info.text,
    content,
    actions: [{ label: "Tutup", kind: "ghost" }]
  });
}

async function enablePushNotifications() {
  let stage = "izin";

  try {
    if (!navigator.onLine) {
      const offline = new Error("Perangkat sedang offline.");

      offline.name = "OfflineError";
      throw offline;
    }

    // Harus dipanggil langsung dari ketukan pengguna.
    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      const denied = new Error("Izin notifikasi tidak diberikan.");

      denied.name = "NotAllowedError";
      throw denied;
    }

    stage = "sw";

    const registration = await withTimeout(
      navigator.serviceWorker.ready,
      8000
    );

    stage = "subscribe";

    const applicationServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);

    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      try {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
      } catch (error) {
        if (error?.name !== "InvalidStateError") throw error;

        // Langganan lama dengan kunci berbeda: hapus lalu daftar ulang.
        const old = await registration.pushManager.getSubscription();

        if (old) await old.unsubscribe();

        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
      }
    }

    stage = "simpan";

    await savePushSubscription(subscription);
    await updateNotifyUi();

    toast("Notifikasi pesan baru diaktifkan.");

  } catch (error) {
    console.error("Aktivasi push gagal (tahap: " + stage + "):", error);

    showPushError(error, stage);
    updateNotifyUi();
  }
}

async function disablePushNotifications() {
  try {
    const subscription = await getPushSubscription();

    if (subscription) {
      await db.rpc("delete_push_subscription", {
        p_endpoint: subscription.endpoint
      });

      await subscription.unsubscribe();
    }

    await updateNotifyUi();

    toast("Notifikasi dimatikan.");

  } catch (error) {
    console.error(error);
    toast("Gagal mematikan notifikasi: " + readableError(error));
  }
}

async function openNotifyModal() {
  if (!pushSupported) {
    const needsInstall = isIOS && !isStandalone;

    openModal({
      title: "Notifikasi belum tersedia",
      text: needsInstall
        ? "Di iPhone/iPad, notifikasi hanya bisa dipakai jika web ini " +
          "ditambahkan ke Layar Utama: ketuk tombol Bagikan, pilih " +
          "\"Tambahkan ke Layar Utama\", lalu buka SimpleChat dari ikon itu."
        : "Browser ini tidak mendukung notifikasi web. Coba Chrome, Edge, " +
          "atau Firefox versi terbaru.",
      actions: [{ label: "Tutup", kind: "ghost" }]
    });

    return;
  }

  if (Notification.permission === "denied") {
    openModal({
      title: "Izin notifikasi diblokir",
      text:
        "Buka pengaturan situs di browser (ikon gembok di address bar, " +
        "lalu Izin > Notifikasi > Izinkan), kemudian coba lagi.",
      actions: [{ label: "Tutup", kind: "ghost" }]
    });

    return;
  }

  const subscription =
    Notification.permission === "granted"
      ? await getPushSubscription()
      : null;

  if (subscription) {
    openModal({
      title: "Notifikasi aktif",
      text:
        "Anda akan menerima notifikasi \"Pesan baru dari @username\" " +
        "saat aplikasi tidak sedang dibuka. Isi pesan tidak ditampilkan.",
      actions: [
        {
          label: "Matikan notifikasi",
          kind: "danger",
          onClick: disablePushNotifications
        },
        { label: "Tutup", kind: "ghost" }
      ]
    });

    return;
  }

  openModal({
    title: "Aktifkan notifikasi?",
    text:
      "Anda akan menerima notifikasi \"Pesan baru dari @username\" saat ada " +
      "pesan masuk dan aplikasi tidak sedang dibuka. Isi pesan tidak " +
      "ditampilkan.",
    actions: [
      {
        label: "Aktifkan",
        kind: "primary",
        onClick: enablePushNotifications
      },
      { label: "Batal", kind: "ghost" }
    ]
  });
}

$("notify-button")?.addEventListener("click", openNotifyModal);


// ==========================================
// BALAS PESAN (REPLY)
// ==========================================

function quoteSnippet(text, max = 120) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();

  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

function quoteAuthor(senderId) {
  if (senderId === currentUser.id) return "Anda";

  return activeProfile ? displayName(activeProfile) : "Lawan chat";
}

// Bar "Membalas ..." di atas kolom pesan (dibuat lewat JS, tanpa ubah HTML).
const replyBar = document.createElement("div");

replyBar.className = "reply-bar hidden";
replyBar.style.cssText =
  "display:flex;align-items:center;gap:10px;padding:8px clamp(12px,4vw,45px);" +
  "background:var(--panel);border-top:1px solid var(--line);";

$("message-form").parentNode.insertBefore(replyBar, $("message-form"));

function renderReplyBar() {
  replyBar.replaceChildren();

  if (!replyTarget) {
    replyBar.classList.add("hidden");
    return;
  }

  const box = document.createElement("div");

  box.style.cssText =
    "flex:1;min-width:0;border-left:3px solid var(--green);padding-left:10px;";

  const name = document.createElement("div");

  name.textContent = "Membalas " + quoteAuthor(replyTarget.sender_id);
  name.style.cssText =
    "font-weight:700;font-size:12px;color:var(--accent-text);";

  const snippet = document.createElement("div");

  snippet.textContent = quoteSnippet(replyTarget.content, 100);
  snippet.style.cssText =
    "font-size:13px;color:var(--muted);overflow:hidden;white-space:nowrap;" +
    "text-overflow:ellipsis;";

  box.append(name, snippet);

  const close = document.createElement("button");

  close.type = "button";
  close.className = "icon-button";
  close.setAttribute("aria-label", "Batal membalas");
  close.append(svgIcon("close", 18));
  close.addEventListener("click", clearReply);

  replyBar.append(box, close);
  replyBar.classList.remove("hidden");
}

function setReplyTarget(message) {
  replyTarget = {
    id: message.id,
    sender_id: message.sender_id,
    content: message.content
  };

  renderReplyBar();
  $("message-input").focus();
}

function clearReply() {
  replyTarget = null;
  renderReplyBar();
}

$("message-input").addEventListener("keydown", (event) => {
  if (event.key === "Escape" && replyTarget) clearReply();
});

// Kutipan di dalam bubble pesan.
function buildQuote(replyId) {
  const quote = document.createElement("div");

  quote.className = "reply-quote";
  quote.dataset.replyId = replyId;
  quote.style.cssText =
    "background:rgba(127,127,127,.16);border-left:3px solid var(--green);" +
    "border-radius:6px;padding:5px 8px;margin-bottom:6px;cursor:pointer;" +
    "overflow:hidden;font-size:13px;line-height:1.35;";

  quote.addEventListener("click", (event) => {
    event.stopPropagation();
    jumpToMessage(replyId);
  });

  fillQuote(quote, replyId);

  return quote;
}

async function fillQuote(quote, replyId) {
  let original = messageCache.get(replyId);

  if (!original) {
    quote.textContent = "Memuat...";

    const { data } = await db
      .from("messages")
      .select("id, sender_id, content")
      .eq("id", replyId)
      .maybeSingle();

    original = data || null;

    if (original) messageCache.set(replyId, original);
  }

  renderQuoteContent(quote, original);
}

function renderQuoteContent(quote, original) {
  quote.replaceChildren();

  if (!original) {
    const gone = document.createElement("div");

    gone.textContent = "Pesan telah dihapus";
    gone.style.cssText = "font-style:italic;opacity:.75;";

    quote.append(gone);
    return;
  }

  const author = document.createElement("div");

  author.textContent = quoteAuthor(original.sender_id);
  author.style.cssText = "font-weight:700;font-size:12px;opacity:.9;";

  const text = document.createElement("div");

  text.textContent = quoteSnippet(original.content, 160);
  text.style.cssText =
    "opacity:.85;display:-webkit-box;-webkit-line-clamp:2;" +
    "-webkit-box-orient:vertical;overflow:hidden;white-space:normal;";

  quote.append(author, text);
}

// Pesan asli dihapus untuk semua orang -> kutipan berubah.
function markQuotesDeleted(messageId) {
  if (!messageId) return;

  messageCache.delete(messageId);

  $("messages")
    .querySelectorAll(`.reply-quote[data-reply-id="${CSS.escape(messageId)}"]`)
    .forEach((quote) => renderQuoteContent(quote, null));
}

// Ketuk kutipan -> loncat ke pesan asli dan beri sorotan sebentar.
function jumpToMessage(messageId) {
  const target = $("messages").querySelector(
    `[data-message-id="${CSS.escape(messageId)}"]`
  );

  if (!target) {
    toast("Pesan asli tidak ditemukan.");
    return;
  }

  target.scrollIntoView({ behavior: "smooth", block: "center" });

  target.style.outline = "2px solid var(--green)";
  target.style.outlineOffset = "2px";

  setTimeout(() => {
    target.style.outline = "";
    target.style.outlineOffset = "";
  }, 1300);
}


// ==========================================
// TAUTAN YANG BISA DIKETUK
// ==========================================

// true = tampilkan konfirmasi sebelum membuka tautan (lebih aman).
const CONFIRM_EXTERNAL_LINKS = true;

const LINK_PATTERN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/gi;

function normalizeLink(raw) {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : "https://" + raw);

    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".")) return null;

    return url.href;
  } catch {
    return null;
  }
}

// Isi pesan ditulis sebagai teks biasa; hanya URL http/https yang jadi tautan.
function renderMessageText(container, text) {
  container.replaceChildren();

  let lastIndex = 0;

  for (const match of text.matchAll(LINK_PATTERN)) {
    let raw = match[0];
    const start = match.index;

    // Tanda baca di ujung kalimat bukan bagian dari tautan.
    while (/[.,!?;:)\]}]$/.test(raw)) raw = raw.slice(0, -1);

    const href = normalizeLink(raw);

    if (!href || !raw) continue;

    if (start > lastIndex) {
      container.append(text.slice(lastIndex, start));
    }

    const link = document.createElement("a");

    link.textContent = raw;
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer nofollow";
    link.style.cssText =
      "color:inherit;text-decoration:underline;text-underline-offset:2px;" +
      "font-weight:600;word-break:break-all;";

    link.addEventListener("click", (event) => {
      // Jangan ikut membuka menu pesan.
      event.stopPropagation();

      if (!CONFIRM_EXTERNAL_LINKS) return;

      event.preventDefault();
      confirmOpenLink(href);
    });

    container.append(link);

    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    container.append(text.slice(lastIndex));
  }
}

function confirmOpenLink(href) {
  let host = href;

  try {
    host = new URL(href).hostname;
  } catch {
    // tetap pakai href penuh
  }

  const box = document.createElement("div");

  box.style.display = "grid";
  box.style.gap = "6px";

  const domain = document.createElement("div");

  domain.textContent = host;
  domain.style.cssText = "font-weight:700;word-break:break-all;";

  const full = document.createElement("div");

  full.textContent = href;
  full.style.cssText =
    "font-size:12px;color:var(--muted);word-break:break-all;";

  box.append(domain, full);

  openModal({
    title: "Buka tautan?",
    text:
      "Anda akan membuka situs di luar SimpleChat. Hati-hati dengan " +
      "tautan dari orang yang tidak dikenal.",
    content: box,
    actions: [
      {
        label: "Buka",
        kind: "primary",
        onClick: () => {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      },
      { label: "Batal", kind: "ghost" }
    ]
  });
}


// ==========================================
// INDIKATOR "SEDANG MENGETIK"
// ==========================================

// Dikirim lewat Realtime Broadcast: tidak disimpan di database.
function sendTyping(isTyping) {
  if (!activeChannel || !activeConversationId || !activeProfile) return;

  if (
    isBlockActive(blocksByMe.get(activeProfile.id)) ||
    isBlockActive(blocksOnMe.get(activeProfile.id))
  ) {
    return;
  }

  activeChannel.send({
    type: "broadcast",
    event: "typing",
    payload: { user_id: currentUser.id, typing: isTyping }
  });
}

// Teks di bawah nama pada header chat.
function setTypingIndicator(on) {
  const sub = $("active-username")?.parentElement?.querySelector(".muted");

  clearTimeout(typingHideTimer);

  if (!sub) return;

  if (on) {
    sub.textContent = "sedang mengetik...";
    sub.style.color = "var(--accent-text)";

    // Pengaman jika sinyal "berhenti" tidak sampai.
    typingHideTimer = setTimeout(() => setTypingIndicator(false), 4500);
  } else {
    sub.textContent = "Percakapan pribadi";
    sub.style.color = "";
  }
}

function handleTyping(data) {
  if (!data || data.user_id === currentUser.id) return;
  if (!activeProfile || data.user_id !== activeProfile.id) return;

  setTypingIndicator(Boolean(data.typing));
}

messageInput.addEventListener("input", () => {
  clearTimeout(typingStopTimer);

  // Kolom dikosongkan: langsung beri tahu berhenti mengetik.
  if (!messageInput.value.trim()) {
    if (lastTypingSentAt) sendTyping(false);

    lastTypingSentAt = 0;
    return;
  }

  const now = Date.now();

  // Maksimal satu sinyal tiap 2,5 detik.
  if (now - lastTypingSentAt > 2500) {
    sendTyping(true);
    lastTypingSentAt = now;
  }

  typingStopTimer = setTimeout(() => {
    sendTyping(false);
    lastTypingSentAt = 0;
  }, 3000);
});


// ==========================================
// HEADER CHAT: IKON KEMBALI & MENU TITIK TIGA
// ==========================================

// Ikon kembali: panah tebal dengan ekor pendek (menggantikan "←").
const backButton = $("back-button");

if (backButton) {
  backButton.innerHTML =
    '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" ' +
    'stroke="currentColor" stroke-width="3" stroke-linecap="round" ' +
    'stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13 5 6 12l7 7"/><path d="M6 12h10"/></svg>';

  backButton.style.padding = "8px 10px";
}

// Tombol titik tiga di pojok kanan atas: menu yang sama dengan tekan lama di list.
const chatHeaderBar = document.querySelector(".chat-header");

if (chatHeaderBar && !$("chat-menu-button")) {
  const moreButton = document.createElement("button");

  moreButton.id = "chat-menu-button";
  moreButton.type = "button";
  moreButton.className = "icon-button";
  moreButton.title = "Menu obrolan";
  moreButton.setAttribute("aria-label", "Menu obrolan");
  moreButton.style.marginLeft = "auto";
  moreButton.style.padding = "8px 10px";

  moreButton.innerHTML =
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" ' +
    'aria-hidden="true"><circle cx="12" cy="5" r="2"/>' +
    '<circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';

  moreButton.addEventListener("click", (event) => {
    // Cegah klik ini langsung menutup menu yang baru dibuka.
    event.stopPropagation();

    if (!activeConversationId || !activeProfile) return;

    const rect = moreButton.getBoundingClientRect();

    // x = lebar layar -> menu otomatis rata kanan di dalam layar.
    openChatMenu(
      window.innerWidth,
      rect.bottom + 4,
      activeConversationId,
      activeProfile
    );
  });

  chatHeaderBar.append(moreButton);
}


// ==========================================
// SPOTLIGHT PESAN (TEKAN LAMA)
// ==========================================

const prefersReducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)"
);

// Satu pesan tetap tajam di atas lapisan gelap + blur.
function showSpotlight(bubble) {
  removeSpotlight();

  const overlay = document.createElement("div");

  overlay.className = "message-spotlight";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.2);" +
    "backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);";

  const animate = !prefersReducedMotion.matches;

  if (animate) {
    overlay.style.opacity = "0";
    overlay.style.transition = "opacity .18s ease";
  }

  // Klik/tap di luar pesan menutup spotlight. Abaikan "klik hantu"
  // yang muncul tepat setelah jari diangkat dari tekan lama.
  overlay.addEventListener("click", (event) => {
    event.stopPropagation();

    if (!spotlightClean && Date.now() - spotlightOpenedAt < 500) return;

    closeAllMenus();
  });

  document.body.append(overlay);

  spotlightOverlay = overlay;
  spotlightBubble = bubble;
  spotlightOpenedAt = Date.now();

  spotlightSaved = {
    position: bubble.style.position,
    zIndex: bubble.style.zIndex,
    transform: bubble.style.transform,
    transformOrigin: bubble.style.transformOrigin,
    transition: bubble.style.transition,
    boxShadow: bubble.style.boxShadow
  };

  // Pesan naik di atas lapisan gelap, tetap di posisinya semula.
  bubble.style.position = "relative";
  bubble.style.zIndex = "45";
  bubble.style.transformOrigin = bubble.classList.contains("mine")
    ? "right center"
    : "left center";
  bubble.style.boxShadow = "0 10px 30px rgba(0,0,0,.45)";

  if (animate) {
    bubble.style.transition = "transform .18s ease";
    bubble.style.transform = "scale(1.03)";

    requestAnimationFrame(() => {
      overlay.style.opacity = "1";
    });
  }
}

function removeSpotlight() {
  if (spotlightBubble && spotlightSaved) {
    Object.assign(spotlightBubble.style, spotlightSaved);
  }

  spotlightOverlay?.remove();

  spotlightOverlay = null;
  spotlightBubble = null;
  spotlightSaved = null;
  spotlightClean = false;
}

// Menu disembunyikan; pesan menyala di atas latar blur + bar emoji ala iPhone.
function enterCleanSpotlight() {
  if (!spotlightBubble || !spotlightOverlay) return;

  spotlightClean = true;

  const animate = !prefersReducedMotion.matches;

  if (animate) {
    spotlightBubble.style.transform = "scale(1.05)";
  }

  // ===== BAR EMOJI =====
  const emojiBar = document.createElement("div");
  emojiBar.className = "spotlight-emoji-bar";

  // Cegah tap pada bar menutup spotlight
  emojiBar.addEventListener("click", (e) => e.stopPropagation());
  emojiBar.addEventListener("touchstart", (e) => e.stopPropagation(), {
    passive: true
  });

  const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

  EMOJIS.forEach((emoji) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "spotlight-emoji-btn";
    btn.textContent = emoji;

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigator.vibrate?.(15);

      // Efek "pantul" singkat pada bubble (kosmetik)
      spotlightBubble.style.transition = "transform .15s ease";
      spotlightBubble.style.transform = "scale(1.02)";

      setTimeout(() => {
        spotlightBubble.style.transform = animate ? "scale(1.05)" : "";
      }, 150);

      toast(emoji + " Reaksi (demo)");
    });

    emojiBar.append(btn);
  });

  const plusBtn = document.createElement("button");
  plusBtn.type = "button";
  plusBtn.className = "spotlight-emoji-btn plus";
  plusBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" ' +
    'stroke="currentColor" stroke-width="2.5" stroke-linecap="round">' +
    '<path d="M12 5v14M5 12h14"/></svg>';

  plusBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    navigator.vibrate?.(10);
    toast("Pilih emoji lain (demo)");
  });

  emojiBar.append(plusBtn);
  spotlightOverlay.append(emojiBar);

  // Posisikan bar tepat di atas bubble (atau di bawah jika tidak muat)
  requestAnimationFrame(() => {
    const rect = spotlightBubble.getBoundingClientRect();
    const barW = emojiBar.offsetWidth;
    const barH = emojiBar.offsetHeight;
    const margin = 8;

    let left = rect.left + rect.width / 2 - barW / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - barW - margin));

    let top = rect.top - barH - 12;
    if (top < margin) top = rect.bottom + 12;

    emojiBar.style.left = left + "px";
    emojiBar.style.top = top + "px";

    requestAnimationFrame(() => emojiBar.classList.add("visible"));
  });

  // Petunjuk singkat
  const hint = document.createElement("div");
  hint.className = "spotlight-hint";
  hint.textContent = "Ketuk di mana saja untuk menutup";
  spotlightOverlay.append(hint);

  setTimeout(() => {
    hint.style.opacity = "0";
  }, 2000);
}

// Menu di bawah pesan (atau di atasnya jika tidak muat), rata sisi pesan.
function positionMenuNear(menu, rect, alignRight) {
  menu.classList.remove("hidden");

  const box = menu.getBoundingClientRect();
  const margin = 8;

  let top = rect.bottom + 8;

  if (top + box.height > window.innerHeight - margin) {
    top = rect.top - box.height - 8;
  }

  top = Math.min(
    Math.max(margin, top),
    window.innerHeight - box.height - margin
  );

  let left = alignRight ? rect.right - box.width : rect.left;

  left = Math.min(
    Math.max(margin, left),
    window.innerWidth - box.width - margin
  );

  menu.style.left = left + "px";
  menu.style.top = top + "px";
}


// ==========================================
// GANTI USERNAME
// ==========================================

function openUsernameModal() {
  const input = document.createElement("input");

  input.type = "text";
  input.maxLength = 20;
  input.value = currentProfile.username;
  input.autocomplete = "off";
  input.autocapitalize = "none";
  input.spellcheck = false;

  const error = document.createElement("p");

  error.className = "error-message";

  const wrapper = document.createElement("div");

  wrapper.style.display = "grid";
  wrapper.style.gap = "6px";
  wrapper.append(input, error);

  let saving = false;

  const save = async () => {
    if (saving) return;

    const username = input.value.trim();

    error.textContent = "";

    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
      error.textContent =
        "Username harus 3–20 karakter: huruf, angka, atau garis bawah (_).";
      return;
    }

    if (username === currentProfile.username) {
      closeModal();
      return;
    }

    saving = true;

    try {
      const { data, error: updateError } = await db
        .from("profiles")
        .update({ username })
        .eq("id", currentUser.id)
        .select("id, username")
        .single();

      if (updateError) throw updateError;

      currentProfile = data;
      renderMyUsername();

      closeModal();
      toast("Username diganti menjadi @" + data.username + ".");

    } catch (err) {
      console.error(err);
      error.textContent = readableError(err);

    } finally {
      saving = false;
    }
  };

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    }
  });

  openModal({
    title: "Ganti Username",
    text:
      "Username lama akan dilepas dan bisa dipakai orang lain. " +
      "Lawan chat melihat username baru setelah halamannya dimuat ulang.",
    content: wrapper,
    actions: [
      { label: "Simpan", kind: "primary", keepOpen: true, onClick: save },
      { label: "Batal", kind: "ghost" }
    ]
  });

  setTimeout(() => {
    input.focus();
    input.select();
  }, 0);
}

$("edit-username-button").addEventListener("click", openUsernameModal);


// ==========================================
// MOBILE BACK BUTTON
// ==========================================

$("back-button").addEventListener("click", () => {
  $("chat-screen").classList.remove("mobile-chat");
});


// ==========================================
// LOGOUT
// ==========================================

$("logout-button").addEventListener("click", async () => {
  const confirmed = window.confirm(
    "Keluar dari akun ini? Akun anonim ini tidak memiliki password untuk dipulihkan."
  );

  if (!confirmed) return;

  if (activeChannel) {
    await db.removeChannel(activeChannel);
  }

  if (inboxChannel) {
    await db.removeChannel(inboxChannel);
  }

  clearTimeout(inboxRefreshTimer);
  clearTimeout(blockExpiryTimer);

  // Perangkat ini tidak lagi menerima notifikasi untuk akun yang keluar.
  try {
    const sub = await getPushSubscription();

    if (sub) {
      await db.rpc("delete_push_subscription", { p_endpoint: sub.endpoint });
    }
  } catch (error) {
    console.warn("Gagal melepas langganan push:", error);
  }

  await db.auth.signOut();

  window.location.reload();
});


// ==========================================
// AUTH STATE
// ==========================================

db.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT") {
    currentUser = null;
    currentProfile = null;
  }
});


// ==========================================
// START APPLICATION
// ==========================================

initialize();


const SUPABASE_URL = "https://olklbwxkyezepfxvpusx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_l_lwHqnIvcNRLpnC4bZV1A_HMsz6Qll";

const { createClient } = window.supabase;
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

const $ = (id) => document.getElementById(id);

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
  $("my-username").textContent =
    "@" + currentProfile.username;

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

  data.forEach((profile) => {
    const button = document.createElement("button");

    button.className = "search-result";

    const name = document.createElement("span");
    name.textContent = "@" + profile.username;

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

  const { data: memberships, error } = await db
    .from("conversation_members")
    .select("conversation_id")
    .eq("user_id", currentUser.id);

  if (error) {
    list.textContent = "Gagal memuat percakapan.";
    console.error(error);
    return;
  }

  list.replaceChildren();

  if (!memberships.length) {
    const empty = document.createElement("p");

    empty.className = "muted empty-hint";
    empty.textContent =
      "Belum ada percakapan. Cari username untuk memulai.";

    list.append(empty);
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
        conversationMap.set(
          member.conversation_id,
          profile
        );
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

  list.replaceChildren();

  let rendered = 0;

  for (const id of ids) {
    const profile = conversationMap.get(id);

    if (!profile) continue;

    rendered++;

    const button = document.createElement("button");

    button.className =
      "conversation-item" +
      (id === activeConversationId ? " selected" : "");

    const avatar = document.createElement("span");

    avatar.className = "avatar";
    avatar.textContent =
      profile.username.slice(0, 1).toUpperCase();

    const meta = document.createElement("span");
    meta.className = "conversation-meta";

    const name = document.createElement("span");

    name.className = "conversation-name";
    name.textContent = "@" + profile.username;

    meta.append(name);
    button.append(avatar, meta);

    button.addEventListener("click", () => {
      openConversation(id, profile);
    });

    list.append(button);
  }

  if (!rendered) {
    renderEmptyConversations(list);
  }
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
  activeConversationId = conversationId;

  $("active-username").textContent =
    "@" + profile.username;

  $("chat-placeholder").classList.add("hidden");
  $("active-chat").classList.remove("hidden");

  $("chat-screen").classList.add("mobile-chat");

  if (activeChannel) {
    await db.removeChannel(activeChannel);
    activeChannel = null;
  }

  await loadMessages();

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
      }
    )
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR") {
        toast("Koneksi realtime pesan bermasalah.");
      }

      if (status === "SUBSCRIBED") {
        console.log("Realtime messages connected.");
      }
    });

  await loadConversations();
}


// ==========================================
// LOAD MESSAGES
// ==========================================

async function loadMessages() {
  const box = $("messages");

  box.replaceChildren();

  const { data, error } = await db
    .from("messages")
    .select("id, conversation_id, sender_id, content, created_at")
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

  const content = document.createElement("div");
  content.className = "message-text";
  content.textContent = String(message.content ?? "");

  const time = document.createElement("span");

  time.className = "message-time";
  time.textContent = formatTime(message.created_at);

  bubble.append(content, time);

  bubble.addEventListener("click", (event) => {
    // Jangan ganggu user yang sedang menyeleksi teks.
    if (String(window.getSelection()).length > 0) return;

    event.stopPropagation();
    openMessageMenu(event, message);
  });

  box.append(bubble);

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
        content
      })
      .select("id, conversation_id, sender_id, content, created_at")
      .single();

    if (error) throw error;

    // Immediately display the confirmed database response.
    // Realtime duplicate is prevented by appendMessage().
    appendMessage(savedMessage);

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
// MESSAGE MENU (SALIN / HAPUS)
// ==========================================

const messageMenu = document.createElement("div");

messageMenu.className = "message-menu hidden";
document.body.append(messageMenu);

function closeMessageMenu() {
  messageMenu.classList.add("hidden");
  messageMenu.replaceChildren();
}

function addMenuItem(label, handler, danger = false) {
  const button = document.createElement("button");

  button.type = "button";
  button.textContent = label;

  if (danger) button.classList.add("danger");

  button.addEventListener("click", async () => {
    closeMessageMenu();
    await handler();
  });

  messageMenu.append(button);
}

function openMessageMenu(event, message) {
  messageMenu.replaceChildren();

  addMenuItem("Salin", () => copyMessage(message));

  addMenuItem("Hapus untuk saya", () => hideMessageForMe(message));

  if (message.sender_id === currentUser.id) {
    addMenuItem(
      "Hapus untuk semua orang",
      () => deleteMessageForEveryone(message),
      true
    );
  }

  messageMenu.classList.remove("hidden");

  // Posisikan di dekat klik, tapi tetap di dalam layar.
  const rect = messageMenu.getBoundingClientRect();
  const margin = 8;

  const left = Math.min(
    Math.max(margin, event.clientX),
    window.innerWidth - rect.width - margin
  );

  const top = Math.min(
    Math.max(margin, event.clientY),
    window.innerHeight - rect.height - margin
  );

  messageMenu.style.left = left + "px";
  messageMenu.style.top = top + "px";
}

document.addEventListener("click", (event) => {
  if (!messageMenu.contains(event.target)) closeMessageMenu();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMessageMenu();
});

$("messages").addEventListener("scroll", closeMessageMenu);
window.addEventListener("resize", closeMessageMenu);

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

  } catch (error) {
    console.error(error);
    toast("Gagal menghapus pesan: " + readableError(error));
  }
}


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

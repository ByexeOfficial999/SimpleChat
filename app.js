
// ==========================================
// WEB CHAT - SUPABASE CONFIGURATION
// ==========================================

const SUPABASE_URL = "https://olklbwxkyezepfxvpusx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_l_lwHqnIvcNRLpnC4bZV1A_HMsz6Qll";

const { createClient } = window.supabase;
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);


// ==========================================
// GLOBAL VARIABLES
// ==========================================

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
let searchTimer = null;
let toastTimer = null;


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
// AUTHENTICATION INITIALIZATION
// ==========================================

async function initialize() {
    try {
        const sessionResult = await db.auth.getSession();

        if (sessionResult.error) {
            throw sessionResult.error;
        }

        let session = sessionResult.data?.session ?? null;

        // Create anonymous account if no session exists.
        if (!session?.user) {
            const authResult = await db.auth.signInAnonymously();

            if (authResult.error) {
                throw authResult.error;
            }

            session = authResult.data?.session ?? null;

            if (!session?.user) {
                throw new Error(
                    "Anonymous session tidak tersedia. Pastikan Anonymous Sign-Ins aktif."
                );
            }
        }

        // Save authenticated user.
        currentUser = session.user;

        if (!currentUser?.id) {
            throw new Error("User ID tidak ditemukan.");
        }

        // Check existing profile.
        const { data: profile, error } = await db
            .from("profiles")
            .select("id, username")
            .eq("id", currentUser.id)
            .maybeSingle();

        if (error) {
            throw error;
        }

        // User has no username yet.
        if (!profile) {
            showScreen("setup");
            $("setup-error").textContent = "";
            $("username-input").focus();
            return;
        }

        currentProfile = profile;

        await enterChat();

    } catch (error) {
        console.error("Initialization error:", error);

        currentUser = null;

        showScreen("setup");

        $("setup-error").textContent =
            "Gagal membuat atau memulihkan sesi. Periksa Anonymous Sign-Ins. Detail: " +
            readableError(error);
    }
}


// ==========================================
// USERNAME REGISTRATION
// ==========================================

$("username-form").addEventListener("submit", async (event) => {
    event.preventDefault();

    const username = $("username-input").value.trim();
    const errorEl = $("setup-error");
    const button = event.submitter;

    errorEl.textContent = "";

    // Ensure authentication is ready.
    if (!currentUser?.id) {
        errorEl.textContent =
            "Sesi pengguna belum tersedia. Muat ulang halaman dan coba lagi.";

        return;
    }

    // Validate username.
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        errorEl.textContent =
            "Username harus 3–20 karakter (huruf, angka, atau _).";

        return;
    }

    button.disabled = true;

    try {
        const { data, error } = await db
            .from("profiles")
            .insert({
                id: currentUser.id,
                username: username
            })
            .select("id, username")
            .single();

        if (error) {
            throw error;
        }

        currentProfile = data;

        await enterChat();

    } catch (error) {
        console.error("Registration error:", error);
        errorEl.textContent = readableError(error);

    } finally {
        button.disabled = false;
    }
});


// ==========================================
// ENTER CHAT APPLICATION
// ==========================================

async function enterChat() {
    $("my-username").textContent =
        "@" + currentProfile.username;

    showScreen("chat");

    await loadConversations();
}


// ==========================================
// SEARCH USERS
// ==========================================

async function searchUsers(term) {
    const container = $("search-results");

    container.replaceChildren();

    if (term.length < 2) {
        return;
    }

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
// CREATE OR OPEN CONVERSATION
// ==========================================

async function openOrCreateConversation(profile) {
    try {
        const { data: conversationId, error } = await db.rpc(
            "create_direct_conversation",
            {
                target_user: profile.id
            }
        );

        if (error) {
            throw error;
        }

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
// LOAD CONVERSATION LIST
// ==========================================

async function loadConversations() {
    const list = $("conversation-list");

    list.replaceChildren();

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

    const otherIds = [
        ...new Set(
            allMembers
                .filter(member => member.user_id !== currentUser.id)
                .map(member => member.user_id)
        )
    ];

    const { data: profiles, error: profilesError } = await db
        .from("profiles")
        .select("id, username")
        .in("id", otherIds);

    if (profilesError) {
        list.textContent = "Gagal memuat profil percakapan.";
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

    for (const id of ids) {
        const profile = conversationMap.get(id);

        if (!profile) continue;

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

    await loadMessages();

    if (activeChannel) {
        await db.removeChannel(activeChannel);
        activeChannel = null;
    }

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
        .subscribe((status) => {
            if (status === "CHANNEL_ERROR") {
                toast("Koneksi realtime bermasalah.");
            }
        });

    await loadConversations();
}


// ==========================================
// LOAD CHAT MESSAGES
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
        toast(
            "Gagal memuat pesan: " +
            readableError(error)
        );

        return;
    }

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

    const box = $("messages");

    // Prevent duplicate messages.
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

    content.textContent = String(message.content ?? "");

    const time = document.createElement("span");

    time.className = "message-time";
    time.textContent = formatTime(message.created_at);

    bubble.append(content, time);

    box.append(bubble);

    box.scrollTop = box.scrollHeight;
}


// ==========================================
// SEND MESSAGE
// ==========================================

$("message-form").addEventListener("submit", async (event) => {
    event.preventDefault();

    const input = $("message-input");
    const content = input.value.trim();

    if (!content || !activeConversationId) {
        return;
    }

    if (!currentUser?.id) {
        toast("Sesi pengguna tidak ditemukan.");
        return;
    }

    const button = event.submitter;

    button.disabled = true;

    try {
        const { error } = await db
            .from("messages")
            .insert({
                conversation_id: activeConversationId,
                sender_id: currentUser.id,
                content: content
            });

        if (error) {
            throw error;
        }

        input.value = "";
        input.focus();

    } catch (error) {
        toast(
            "Pesan gagal dikirim: " +
            readableError(error)
        );

        console.error(error);

    } finally {
        button.disabled = false;
    }
});


// ==========================================
// BACK BUTTON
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

    if (!confirmed) {
        return;
    }

    if (activeChannel) {
        await db.removeChannel(activeChannel);
        activeChannel = null;
    }

    await db.auth.signOut();

    window.location.reload();
});


// ==========================================
// AUTH STATE LISTENER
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

// Lanmao Space 留言板：Supabase 存储 + 店主审核后公开显示。
// 规则：登录用户才能提交；提交后 approved 默认 false，页面只读 approved
// 为 true 的留言；店主在 Supabase 后台把 approved 改成 true 才会公开。
// 访客填的邮箱只写入数据库，前端读取时不查 email 字段，页面上不显示。
// 头像不直接查 profiles 表：guestbook_public_list 函数只返回已通过审核的
// 留言 + 头像字段，不暴露 user_id / 邮箱；函数不存在时回退查表 + 默认头像。
// 所有用户输入都用 textContent 渲染，不用 innerHTML 拼用户内容。
// 表还没建好时不让页面崩掉：显示提示，文字内容照常浏览。

import {getCachedSession, getSupabase, isConfigured } from './lib/supabase-client.js';
import { avatarDisplay, avatarPublicUrl, fallbackAvatarDisplay } from './lib/avatar.mjs';

let supabase = null;
let lastSubmitAt = 0;
let loadEpoch = 0;
// 点赞状态按留言 id 索引；guestbook-likes.sql 还没跑时 likesAvailable 会被置 false，
// 整条列表照常显示，只是不出现点赞按钮（不是报错，也不是点了没反应）。
const likeIndex = new Map();
let likesAvailable = true;

// 动效曲线取自参考站的动画词汇表：pop 用带过冲的 (.34,1.56,.64,1)，
// 位移/淡入用全站统一的 (.22,1,.36,1)，时长 .42s/.22s/.16s。
// 只在 Web Animations API 上做，不写内联样式、不加 class 再手动摘除——
// 反复点同一条时，重放动画靠的是新的 animate() 调用，而不是重置样式。
const EASE_POP = "cubic-bezier(.34,1.56,.64,1)";
const EASE_OUT = "cubic-bezier(.22,1,.36,1)";

function motionAllowed() {
    return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function playLikeMotion(button) {
    if (!motionAllowed()) return;
    const icon = button.querySelector(".guestbook-like-icon");
    if (icon?.animate) {
        icon.animate(
            [{ transform: "scale(.8)", opacity: 0 }, { transform: "scale(1.06)", opacity: 1 }, { transform: "scale(1)" }],
            { duration: 420, easing: EASE_POP }
        );
    }
    if (!button.animate || button.dataset.busy === "ring") return;
    // 一次性扩散环：append 一个空 span，动画结束自己摘掉，不留 DOM 垃圾。
    const ring = document.createElement("span");
    ring.className = "guestbook-like-ring";
    ring.setAttribute("aria-hidden", "true");
    button.append(ring);
    button.dataset.busy = "ring";
    ring.animate(
        [{ transform: "scale(.55)", opacity: 0.55 }, { transform: "scale(2)", opacity: 0 }],
        { duration: 520, easing: EASE_OUT }
    ).onfinish = () => { ring.remove(); delete button.dataset.busy; };
}

function likeLabel(liked, count) {
    return `${count} 赞 · ${liked ? "已点赞" : "点赞"}`;
}

function renderLikeButton(item) {
    const state = likeIndex.get(item.id);
    if (!likesAvailable || !state) return null;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "guestbook-like";
    button.dataset.id = item.id;
    button.setAttribute("aria-pressed", state.liked ? "true" : "false");
    button.setAttribute("aria-label", likeLabel(state.liked, state.count));
    const icon = document.createElement("span");
    icon.className = "guestbook-like-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = state.liked ? "♥" : "♡";
    const count = document.createElement("span");
    count.className = "guestbook-like-count";
    count.textContent = state.count;
    button.append(icon, count);
    return button;
}

// 就地更新一张卡片，不重刷整个列表：重刷会把滚动位置顶回顶部。
// moveCount 控制数字要不要滑一下——只有状态真的变了才该动，服务端回填纠偏时不再动第二次。
function applyLikeState(id, state, button, moveCount = false) {
    likeIndex.set(id, state);
    if (!button) return;
    const icon = button.querySelector(".guestbook-like-icon");
    const count = button.querySelector(".guestbook-like-count");
    button.setAttribute("aria-pressed", state.liked ? "true" : "false");
    button.setAttribute("aria-label", likeLabel(state.liked, state.count));
    if (icon) icon.textContent = state.liked ? "♥" : "♡";
    if (count) {
        count.textContent = state.count;
        if (moveCount && motionAllowed() && count.animate) {
            count.animate(
                [{ transform: "translateY(6px)", opacity: 0 }, { transform: "none", opacity: 1 }],
                { duration: 220, easing: EASE_OUT }
            );
        }
    }
}

async function loadLikeState() {
    try {
        const { data, error } = await supabase.rpc("guestbook_like_state");
        if (error) throw error;
        likeIndex.clear();
        for (const row of data || []) {
            likeIndex.set(row.id, { count: Number(row.like_count), liked: row.liked_by_me === true });
        }
        likesAvailable = true;
    } catch (error) {
        // 多半是 guestbook-likes.sql 还没在 Supabase 跑。整排按钮收起来，
        // 比留下一个点了必然报错的心形好。
        console.error("guestbook_like_state unavailable, hiding like buttons", error);
        likesAvailable = false;
        likeIndex.clear();
    }
}

function formatDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString("zh-CN");
}

function setStatus(message) {
    const status = document.getElementById("guestbookStatus");
    if (status) status.textContent = message;
}

function renderMessages(messages) {
    const list = document.getElementById("messagesList");
    if (!list) return;
    list.replaceChildren();
    if (messages.length === 0) {
        const empty = document.createElement("p");
        empty.className = "guestbook-empty";
        empty.textContent = "还没有通过审核的留言，欢迎来做第一条留言～";
        list.append(empty);
        return;
    }
    for (const item of messages) {
        const display = avatarDisplay(item) || fallbackAvatarDisplay(item.name || "");
        const row = document.createElement("div");
        row.className = "message-item";
        row.dataset.messageId = item.id;
        const avatar = document.createElement("div");
        avatar.className = "message-avatar";
        if (display.type === "image") {
            const img = document.createElement("img");
            img.src = avatarPublicUrl(supabase, display.path);
            img.alt = "";
            img.loading = "lazy";
            avatar.append(img);
        } else {
            avatar.style.background = display.color;
            avatar.textContent = display.emoji;
        }
        const content = document.createElement("div");
        content.className = "message-content";
        const header = document.createElement("div");
        header.className = "message-header";
        const name = document.createElement("span");
        name.className = "message-name";
        name.textContent = item.name;
        const time = document.createElement("span");
        time.className = "message-time";
        time.textContent = formatDate(item.created_at);
        header.append(name, time);
        const body = document.createElement("p");
        body.textContent = item.message;
        content.append(header, body);
        const like = renderLikeButton(item);
        if (like) {
            const actions = document.createElement("div");
            actions.className = "message-actions";
            actions.append(like);
            content.append(actions);
        }
        row.append(avatar, content);
        list.append(row);
    }
}

function hydrateLikeButtons() {
    const list = document.getElementById("messagesList");
    if (!list) return;
    for (const row of list.children || []) {
        const id = row.dataset?.messageId;
        if (!id) continue;
        const content = row.querySelector?.(".message-content");
        if (!content) continue;
        const existingActions = content.querySelector?.(".message-actions");
        const button = renderLikeButton({ id });
        if (!button) {
            existingActions?.remove?.();
            continue;
        }
        if (existingActions) {
            existingActions.replaceChildren(button);
        } else {
            const actions = document.createElement("div");
            actions.className = "message-actions";
            actions.append(button);
            content.append(actions);
        }
    }
}

async function loadMessages() {
    const list = document.getElementById("messagesList");
    if (!list) return;
    const epoch = ++loadEpoch;
    const likePromise = loadLikeState();
    let rows = null;
    // 首选公开列表函数：只返回已通过审核的留言 + 头像，不暴露 user_id / 邮箱。
    // 函数还没建好（avatars.sql 未运行）时回退直接查表，头像用默认 emoji。
    try {
        const { data, error } = await supabase.rpc("guestbook_public_list");
        if (error) throw error;
        rows = data || [];
    } catch (error) {
        console.error("guestbook_public_list unavailable, falling back to table select", error);
        try {
            const { data, error: selectError } = await supabase
                .from("guestbook_messages")
                .select("id, name, message, created_at")
                .eq("approved", true)
                .order("created_at", { ascending: false })
                .limit(50);
            if (selectError) throw selectError;
            rows = data || [];
        } catch (fallbackError) {
            console.error(fallbackError);
            if (epoch !== loadEpoch) return;
            list.replaceChildren();
            const note = document.createElement("p");
            note.className = "guestbook-empty";
            note.textContent = "留言列表暂时读不出来，请刷新后再试；如果是刚上线，请店主先在 Supabase 运行 guestbook.sql。";
            list.append(note);
            return;
        }
    }
    if (epoch !== loadEpoch) return;
    renderMessages(rows);
    likePromise.then(() => {
        if (epoch === loadEpoch) hydrateLikeButtons();
    });
}

const STORAGE_KEY_GUESTBOOK_DRAFT = 'lanmao_guestbook_draft_v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getAccountDraftKey(userId) {
    return typeof userId === "string" && userId
        ? `${STORAGE_KEY_GUESTBOOK_DRAFT}:account:${encodeURIComponent(userId)}`
        : null;
}

function buildSubmissionSnapshot(name, email, message) {
    return JSON.stringify({
        name: String(name || "").trim(),
        email: String(email || "").trim(),
        message: String(message || "").trim()
    });
}

function createSubmissionId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
}

function initGuestbookEnhancements() {
    const nameInput = document.getElementById("name");
    const emailInput = document.getElementById("email");
    const messageInput = document.getElementById("message");
    const countEl = document.getElementById("guestbookCharCount");
    const draftNotice = document.getElementById("guestbookDraftNotice");
    const retryBtn = document.getElementById("guestbookRetryBtn");
    const quickTags = document.querySelectorAll(".quick-tag-pill");
    // 将幂等提交编号绑定到当前发送内容快照：同内容重试沿用编号，内容变更则重建编号，
    // 防止上次请求已入库但回包丢失时，修改后重发误命中旧编号而丢掉新编辑。
    let submissionAttempt = null;
    // 草稿按已确认的登录用户隔离；身份确认前不自动恢复旧的无归属草稿，避免共用浏览器串账号。
    let activeUserId = null;

    function updateCharCount() {
        if (!messageInput || !countEl) return;
        const len = messageInput.value.length;
        countEl.textContent = `${len} / 2000`;
        countEl.classList.toggle("near-limit", len >= 1900 && len <= 2000);
        countEl.classList.toggle("over-limit", len > 2000);
    }

    function currentSnapshot() {
        return buildSubmissionSnapshot(
            nameInput ? nameInput.value : "",
            emailInput ? emailInput.value : "",
            messageInput ? messageInput.value : ""
        );
    }

    function getSubmissionId(snapshot = currentSnapshot()) {
        const normalizedSnapshot = typeof snapshot === "string" ? snapshot : currentSnapshot();
        if (submissionAttempt && submissionAttempt.snapshot === normalizedSnapshot) {
            return submissionAttempt.id;
        }
        submissionAttempt = {
            id: createSubmissionId(),
            snapshot: normalizedSnapshot
        };
        return submissionAttempt.id;
    }

    function saveDraft() {
        try {
            const nameVal = nameInput ? nameInput.value.trim() : "";
            const emailVal = emailInput ? emailInput.value.trim() : "";
            const msgVal = messageInput ? messageInput.value : "";
            const snapshot = buildSubmissionSnapshot(nameVal, emailVal, msgVal);
            if (submissionAttempt && submissionAttempt.snapshot !== snapshot) {
                submissionAttempt = null;
            }
            const key = getAccountDraftKey(activeUserId);
            if (!key) return;
            if (nameVal || emailVal || msgVal.trim()) {
                const payload = {
                    userId: activeUserId,
                    name: nameVal,
                    email: emailVal,
                    message: msgVal,
                    savedAt: Date.now()
                };
                if (submissionAttempt) {
                    payload.submissionId = submissionAttempt.id;
                    payload.submissionSnapshot = submissionAttempt.snapshot;
                }
                localStorage.setItem(key, JSON.stringify(payload));
            } else {
                submissionAttempt = null;
                localStorage.removeItem(key);
            }
        } catch (_) {}
    }

    function clearDraft() {
        try {
            submissionAttempt = null;
            const key = getAccountDraftKey(activeUserId);
            if (key) localStorage.removeItem(key);
            if (draftNotice) draftNotice.hidden = true;
            if (retryBtn) retryBtn.hidden = true;
        } catch (_) {}
    }

    function clearDraftForSnapshot(submittedSnapshot) {
        const liveSnapshot = currentSnapshot();
        if (submissionAttempt && submissionAttempt.snapshot === submittedSnapshot) {
            submissionAttempt = null;
        }
        if (draftNotice) draftNotice.hidden = true;
        if (retryBtn) retryBtn.hidden = true;
        if (liveSnapshot === submittedSnapshot) {
            try {
                const key = getAccountDraftKey(activeUserId);
                if (key) localStorage.removeItem(key);
            } catch (_) {}
            return true;
        }
        // 等待响应期间用户又输入了新文字：保留当前输入与对应本地草稿，不误清空新内容。
        try {
            const key = getAccountDraftKey(activeUserId);
            if (key) {
                const raw = localStorage.getItem(key);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    const storedSnap = buildSubmissionSnapshot(parsed?.name, parsed?.email, parsed?.message);
                    if (storedSnap === submittedSnapshot) localStorage.removeItem(key);
                }
            }
        } catch (_) {}
        saveDraft();
        return false;
    }

    function restoreDraft() {
        try {
            const key = getAccountDraftKey(activeUserId);
            if (!key) return;
            const raw = localStorage.getItem(key);
            if (!raw) return;
            const draft = JSON.parse(raw);
            if (!draft || typeof draft !== "object") return;
            if (draft.userId && draft.userId !== activeUserId) return;
            let restored = false;
            if (draft.name && nameInput && !nameInput.value) {
                nameInput.value = draft.name;
                restored = true;
            }
            if (draft.email && emailInput && !emailInput.value) {
                emailInput.value = draft.email;
                restored = true;
            }
            if (draft.message && messageInput && !messageInput.value) {
                messageInput.value = draft.message;
                restored = true;
            }
            const domSnapshot = currentSnapshot();
            const draftSnapshot = typeof draft.submissionSnapshot === "string"
                ? draft.submissionSnapshot
                : buildSubmissionSnapshot(draft.name, draft.email, draft.message);
            if (typeof draft.submissionId === "string" && UUID_RE.test(draft.submissionId) && draftSnapshot === domSnapshot) {
                submissionAttempt = {
                    id: draft.submissionId,
                    snapshot: domSnapshot
                };
            } else {
                submissionAttempt = null;
            }
            if (restored) {
                updateCharCount();
                if (draftNotice) {
                    draftNotice.hidden = false;
                    setTimeout(() => {
                        if (draftNotice) draftNotice.hidden = true;
                    }, 4500);
                }
            }
        } catch (_) {}
    }

    function setActiveUser(nextUserId, form) {
        const uid = typeof nextUserId === "string" && nextUserId ? nextUserId : null;
        if (uid === activeUserId) return;
        if (activeUserId && activeUserId !== uid) {
            submissionAttempt = null;
            form?.reset?.();
            updateCharCount();
            if (draftNotice) draftNotice.hidden = true;
            if (retryBtn) retryBtn.hidden = true;
        }
        const wasNull = activeUserId === null;
        activeUserId = uid;
        if (uid) {
            const hasLiveInput = Boolean(
                (nameInput && nameInput.value.trim()) ||
                (emailInput && emailInput.value.trim()) ||
                (messageInput && messageInput.value.trim())
            );
            if (wasNull && hasLiveInput) {
                saveDraft();
            } else {
                restoreDraft();
            }
        }
    }

    if (nameInput) nameInput.addEventListener("input", saveDraft);
    if (emailInput) emailInput.addEventListener("input", saveDraft);
    if (messageInput) {
        messageInput.addEventListener("input", () => {
            updateCharCount();
            saveDraft();
        });
    }

    updateCharCount();

    quickTags.forEach(pill => {
        pill.addEventListener("click", () => {
            if (!messageInput) return;
            const textToAdd = pill.dataset.msg || pill.textContent;
            if (!messageInput.value.trim()) {
                messageInput.value = textToAdd;
            } else {
                messageInput.value = messageInput.value.trim() + "\n" + textToAdd;
            }
            messageInput.focus();
            updateCharCount();
            saveDraft();
        });
    });

    return {
        updateCharCount,
        saveDraft,
        clearDraft,
        clearDraftForSnapshot,
        restoreDraft,
        getSubmissionId,
        setActiveUser,
        getActiveUser: () => activeUserId,
    };
}

async function init() {
    const form = document.getElementById("messageForm");
    if (!form) return;
    const {
        updateCharCount,
        saveDraft,
        clearDraftForSnapshot,
        getSubmissionId,
        setActiveUser,
        getActiveUser,
    } = initGuestbookEnhancements();
    let supabaseLoading = false;
    let waitingForInit = false;
    let submitting = false;
    window.__lanmaoHasPendingWork = () => submitting || waitingForInit ||
        Boolean(form.querySelector?.('textarea')?.value?.trim());
    let authListenerBound = false;

    function bindAuthListener() {
        if (authListenerBound || typeof supabase?.auth?.onAuthStateChange !== "function") return;
        authListenerBound = true;
        supabase.auth.onAuthStateChange((event, session) => {
            if (event === "SIGNED_OUT") {
                setActiveUser(null, form);
                return;
            }
            setActiveUser(session?.user?.id || null, form);
        });
    }

    async function syncSessionUser() {
        if (!supabase?.auth?.getSession) return;
        try {
            const { data } = await getCachedSession({client:supabase});
            setActiveUser(data?.session?.user?.id || null, form);
        } catch (_) {}
    }

    // 同步绑定事件监听，确保弱网下刚打开首页就点发送也不会走浏览器原生提交刷新页面。
    // 事件委托：列表每次刷新都整体 replaceChildren，逐条绑监听会越绑越多。
    const list = document.getElementById("messagesList");
    list?.addEventListener("click", async (event) => {
        if (!supabase) return;
        const button = event.target.closest?.(".guestbook-like");
        if (!button || button.dataset.pending === "1") return;
        const id = button.dataset.id;
        const before = likeIndex.get(id);
        if (!before) return;
        // 先占位再 await：取会话也是一次异步，两连点若都跑到会话检查那儿，
        // 就会并发出两个请求，后回来的覆盖掉先回来的，显示的状态和最后一次点击相反。
        button.dataset.pending = "1";
        button.disabled = true;
        try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (!sessionData?.session) {
                // 和提交留言不同，点赞不该把人整页带走：误点心形就把人踢到登录页太粗暴。
                setStatus("登录后就能给留言点赞了。");
                return;
            }
            const next = { count: Math.max(0, before.count + (before.liked ? -1 : 1)), liked: !before.liked };
            applyLikeState(id, next, button, true);
            if (next.liked) playLikeMotion(button);
            const { data, error } = await supabase.rpc("guestbook_set_like", {
                p_message_id: id,
                p_liked: next.liked
            });
            if (error) throw error;
            const row = (data || [])[0];
            if (!row) throw new Error("guestbook_set_like 没返回计数");
            applyLikeState(id, { count: Number(row.like_count), liked: row.liked_by_me === true }, button);
        } catch (error) {
            console.error(error);
            // 服务端没收下就把票数还回去，不能让页面显示一个不存在的赞。
            applyLikeState(id, before, button, true);
            setStatus("点赞没存上，请检查网络后再点一次。");
        } finally {
            delete button.dataset.pending;
            button.disabled = false;
        }
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitting) return;
        const button = form.querySelector('button[type="submit"]');
        const retryBtn = document.getElementById("guestbookRetryBtn");
        const nameEl = document.getElementById("name");
        const emailEl = document.getElementById("email");
        const messageEl = document.getElementById("message");
        const name = nameEl ? nameEl.value.trim() : "";
        const email = emailEl ? emailEl.value.trim() : "";
        const message = messageEl ? messageEl.value.trim() : "";
        saveDraft();

        if (!isConfigured()) {
            setStatus("留言功能还没接好，请稍后再试。");
            return;
        }
        if (supabaseLoading) {
            waitingForInit = true;
            setStatus("留言功能正在加载，已为你保存草稿，请稍候再试。");
            return;
        }
        if (!name || !message) return;
        if (name.length > 40) {
            setStatus("昵称太长了，请控制在 40 个字以内。");
            return;
        }
        if (message.length > 2000) {
            setStatus("留言太长了，请控制在 2000 个字以内。");
            return;
        }
        if (Date.now() - lastSubmitAt < 10000) {
            setStatus("提交太快了，请稍等一会儿再试。");
            return;
        }
        submitting = true;
        if (button) button.disabled = true;
        if (retryBtn) retryBtn.hidden = true;
        setStatus("正在提交…");
        const snapshot = buildSubmissionSnapshot(name, email, message);
        const submissionId = getSubmissionId(snapshot);
        saveDraft();
        try {
            if (!supabase) {
                supabase = await getSupabase();
                bindAuthListener();
                void loadMessages();
            }
            const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
            if (sessionError) throw sessionError;
            if (!sessionData.session) {
                setActiveUser(null, form);
                window.location.replace(`login.html?next=${encodeURIComponent(window.location.pathname)}`);
                return;
            }
            if (sessionData.session.user?.id && sessionData.session.user.id !== getActiveUser()) {
                setActiveUser(sessionData.session.user.id, form);
            }
            saveDraft();
            let submitError = null;
            try {
                const { error } = await supabase.rpc("guestbook_submit", {
                    p_name: name,
                    p_email: email || null,
                    p_message: message,
                    p_client_submission_id: submissionId
                });
                submitError = error || null;
            } catch (err) {
                submitError = err;
            }
            if (submitError) {
                const msg = String(submitError.message || "");
                const missingRpc = submitError.code === "PGRST202" || submitError.code === "42883"
                    || /guestbook_submit|Could not find the function|does not exist/i.test(msg);
                if (!missingRpc) throw submitError;
                const { error: insertError } = await supabase.from("guestbook_messages").insert({
                    user_id: sessionData.session.user.id,
                    name,
                    email: email || null,
                    message
                });
                if (insertError) throw insertError;
            }
            lastSubmitAt = Date.now();
            if (clearDraftForSnapshot(snapshot)) {
                form.reset();
                updateCharCount();
                setStatus("留言已提交，店主审核通过后才会公开显示，感谢你的留言！");
            } else {
                updateCharCount();
                setStatus("留言已提交，店主审核通过后才会公开显示；等待期间新输入的内容已为你保留。");
            }
        } catch (error) {
            console.error(error);
            saveDraft();
            const text = String(error && error.message ? error.message : "");
            setStatus(
                text.includes("guestbook_messages")
                    ? "留言功能还没接好：请店主先在 Supabase 运行 guestbook.sql，之后再提交。"
                    : "提交失败，已为你妥善保存草稿，请检查网络后点击【重试发送】。"
            );
            if (retryBtn) {
                retryBtn.hidden = false;
                retryBtn.onclick = () => {
                    retryBtn.hidden = true;
                    if (typeof form.requestSubmit === 'function') {
                        form.requestSubmit();
                    } else {
                        form.dispatchEvent(new Event('submit', { cancelable: true }));
                    }
                };
            }
        } finally {
            submitting = false;
            if (button) button.disabled = false;
        }
    });

    if (!isConfigured()) {
        setStatus("留言功能还没接好，请稍后再试。");
        return;
    }
    supabaseLoading = true;
    try {
        supabase = await getSupabase();
    } catch (error) {
        console.error(error);
        waitingForInit = false;
        setStatus("留言功能暂时加载失败，请检查网络，刷新后再试。");
        return;
    } finally {
        supabaseLoading = false;
    }
    bindAuthListener();
    await syncSessionUser();
    if (waitingForInit) {
        waitingForInit = false;
        setStatus("留言功能已就绪，请点击发送留言。");
    }
    await loadMessages();
}

init();

document.addEventListener('guestbook-reviewed', () => { if (supabase) loadMessages(); });

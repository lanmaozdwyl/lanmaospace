import {validateNewPassword} from './lib/account-security.mjs';
// Lanmao Space 全站登录页：登录、注册、忘记密码、重置密码都在这里。
// 访客可以自己注册邮箱账号；备忘录只认店主账号，那层检查在 memo.js 里。
// 密码只交给 Supabase Auth，从不在本站保存或写进仓库。

import { getSupabase, isConfigured, getConfigError } from './lib/supabase-client.js';

const $ = (id) => document.getElementById(id);

const panels = {
    login: $("login-panel"),
    register: $("register-panel"),
    forgot: $("forgot-panel"),
    recovery: $("recovery-panel")
};

let supabase = null;
let pendingConfirmEmail = "";

const STORAGE_PREFIX_FORGOT_COOLDOWN = 'lanmao_auth_forgot_cooldown_';
const STORAGE_KEY_RESEND_COOLDOWN = 'lanmao_auth_resend_cooldown';

const mailCooldownMs = 60000;
const deadlines = new Map();
let forgotBusy = false;
let resendBusy = false;
let suspended = false;
let forgotRefresh = 0;

function setButtonText(btn, text) {
    if (!btn) return;
    const span = btn.querySelector?.('span');
    if (span) span.textContent = text;
    else btn.textContent = text;
}

function forgotEmail() { return $("forgot-email").value.trim().toLowerCase(); }
function registerEmail() { return $("register-email").value.trim().toLowerCase(); }

// Retain only a short-lived deadline in storage. Without Web Crypto use memory
// only. The digest avoids putting a readable email in the storage key.
async function forgotKey(email) {
    if (!email) return STORAGE_PREFIX_FORGOT_COOLDOWN + 'global';
    try {
        const data = new TextEncoder().encode('lanmao-forgot:' + email);
        const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
        const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        return STORAGE_PREFIX_FORGOT_COOLDOWN + 'v2_' + hex;
    } catch {
        return 'memory:' + email;
    }
}

function rememberDeadline(key, expires) {
    deadlines.set(key, expires);
    if (key.startsWith('memory:')) return;
    try { localStorage.setItem(key, String(expires)); } catch {}
}

function readDeadline(key) {
    const now = Date.now();
    const valid = value => value > now && value <= now + mailCooldownMs;
    let expiry = deadlines.get(key) || 0;
    if (!valid(expiry)) { deadlines.delete(key); expiry = 0; }
    if (!key.startsWith('memory:')) {
        try {
            const raw = localStorage.getItem(key);
            if (valid(Number(raw))) expiry = Math.max(expiry, Number(raw));
            else if (raw !== null && localStorage.getItem(key) === raw) localStorage.removeItem(key);
        } catch {}
    }
    return expiry;
}

function forgotDeadline(email, key) {
    const legacy = STORAGE_PREFIX_FORGOT_COOLDOWN + (email ? encodeURIComponent(email) : 'global');
    const saved = readDeadline(key);
    const previous = email ? readDeadline(legacy) : 0;
    if (previous) {
        rememberDeadline(key, Math.max(saved, previous));
        try { localStorage.removeItem(legacy); } catch {}
    }
    return Math.max(saved, previous, readDeadline(STORAGE_PREFIX_FORGOT_COOLDOWN + 'global'));
}

function createCooldown(buttonId, label, busy) {
    let timer = null;
    function stop(reset = true) {
        if (timer !== null) clearInterval(timer);
        timer = null;
        if (reset && !busy()) {
            const button = $(buttonId);
            setButtonText(button, label);
            button.disabled = false;
        }
    }
    function show(key, expires) {
        stop(false);
        if (suspended) return;
        if (expires <= Date.now()) { stop(); return; }
        const button = $(buttonId);
        function tick() {
            const seconds = Math.ceil((expires - Date.now()) / 1000);
            if (seconds <= 0 || seconds > 60) {
                readDeadline(key);
                stop();
                return;
            }
            setButtonText(button, seconds + ' 秒后可重新发送');
            button.disabled = true;
        }
        timer = setInterval(tick, 1000);
        tick();
    }
    return {stop, show};
}

const forgotClock = createCooldown('forgot-button', '发送重置邮件', () => forgotBusy);
const resendClock = createCooldown('resend-confirm', '重新发送确认邮件', () => resendBusy);
const stopForgotCooldown = forgotClock.stop;
const stopResendCooldown = resendClock.stop;

async function restoreForgotCooldown() {
    const generation = ++forgotRefresh;
    const email = forgotEmail();
    const key = await forgotKey(email);
    if (generation !== forgotRefresh || email !== forgotEmail() || suspended || forgotBusy) return;
    forgotClock.show(key, forgotDeadline(email, key));
}

function restoreResendCooldown() {
    if (!resendBusy) resendClock.show(STORAGE_KEY_RESEND_COOLDOWN, readDeadline(STORAGE_KEY_RESEND_COOLDOWN));
}

function showOnly(name) {
    for (const [key, panel] of Object.entries(panels)) {
        panel.hidden = key !== name;
    }
    if (name === "forgot") {
        restoreForgotCooldown();
    } else if (name === "register") {
        restoreResendCooldown();
    }
}

function safeNext() {
    const raw = new URLSearchParams(window.location.search).get("next") || "";
    if (!raw) return "desk.html";
    let parsed;
    try {
        parsed = new URL(raw, window.location.origin);
    } catch {
        return "index.html";
    }
    if (parsed.origin !== window.location.origin) return "index.html";
    const allowed = ["/", "/index", "/index.html", "/desk", "/desk.html", "/memo", "/memo.html", "/tools", "/tools/", "/tools/index.html", "/study", "/study/", "/study/index.html", "/profile", "/profile.html", "/space", "/space.html", "/account", "/account.html", "/reader", "/reader.html"];
    if (!allowed.includes(parsed.pathname)) return "index.html";
    return parsed.pathname + parsed.search + parsed.hash;
}

function goNext() {
    window.location.replace(safeNext());
}

function authErrorMessage(error) {
    const message = String(error && error.message ? error.message : "");
    if (message.startsWith("新密码") || message.startsWith("密码请控制")) return message;
    if (message.includes("Invalid login credentials")) return "邮箱或密码不对，请再试一次。";
    if (message.includes("Email not confirmed")) return "这个邮箱还没有确认，请先点确认邮件里的链接，再回来登录。";
    if (message.includes("User already registered")) return "这个邮箱已经注册过了，请直接登录。";
    if (message.includes("Signups not allowed")) return "注册暂时没有打开，请联系店主在 Supabase 后台打开注册后再试。";
    if (message.includes("Password should be at least")) return "新密码至少需要 8 位并包含英文字母和数字，请按要求重试。";
    if (message.includes("Unable to validate email address")) return "这个邮箱地址看起来不对，请检查后再试。";
    if (message.includes("For security purposes")) return "尝试太频繁了，请稍等一会儿再试。";
    return "操作失败，请检查网络或 Supabase 项目是否暂停，刷新后再试。";
}

function clearPasswordInputs() {
    const list = [
        ...document.querySelectorAll('input[type="password"]'),
        ...(document.querySelectorAll?.('input[data-password-field]') || [])
    ];
    const seen = new Set();
    for (const input of list) {
        if (!input || seen.has(input)) continue;
        seen.add(input);
        input.value = "";
        if (input.type === 'text') {
            input.type = 'password';
            const btn = document.querySelector?.(`.password-toggle-btn[data-target="${input.id}"]`);
            if (btn) {
                btn.setAttribute?.('aria-label', '显示密码');
                btn.setAttribute?.('title', '显示密码');
                btn.classList?.remove?.('revealed');
                const icon = btn.querySelector?.('.password-toggle-icon');
                if (icon) icon.textContent = '👁️';
            }
        }
    }
}

function initPasswordToggles() {
    const toggleButtons = document.querySelectorAll?.('.password-toggle-btn') || [];
    toggleButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.dataset?.target || btn.getAttribute?.('data-target');
            const input = targetId ? $(targetId) : null;
            if (!input) return;
            const isPassword = input.type === 'password';
            input.type = isPassword ? 'text' : 'password';
            btn.setAttribute?.('aria-label', isPassword ? '隐藏密码' : '显示密码');
            btn.setAttribute?.('title', isPassword ? '隐藏密码' : '显示密码');
            if (isPassword) {
                btn.classList?.add?.('revealed');
            } else {
                btn.classList?.remove?.('revealed');
            }
            const icon = btn.querySelector?.('.password-toggle-icon');
            if (icon) icon.textContent = isPassword ? '🙈' : '👁️';
            input.focus?.({ preventScroll: true });
        });
    });
}

$("go-register").addEventListener("click", () => {
    $("register-status").textContent = "";
    clearPasswordInputs();
    showOnly("register");
    $("register-email").focus();
});
$("back-to-login").addEventListener("click", () => {
    $("login-status").textContent = "";
    clearPasswordInputs();
    showOnly("login");
    $("login-email").focus();
});
$("go-forgot").addEventListener("click", () => {
    $("forgot-status").textContent = "";
    clearPasswordInputs();
    showOnly("forgot");
    $("forgot-email").focus();
});
$("forgot-back").addEventListener("click", () => {
    $("login-status").textContent = "";
    clearPasswordInputs();
    showOnly("login");
});

$("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("login-button");
    button.disabled = true;
    $("login-status").textContent = "";
    try {
        const { data, error } = await supabase.auth.signInWithPassword({
            email: $("login-email").value.trim(),
            password: $("login-password").value
        });
        if (error) throw error;
        if (!data.session) throw new Error("Email not confirmed");
        goNext();
    } catch (error) {
        console.warn("认证请求未完成，请查看页面提示。");
        $("login-status").textContent = authErrorMessage(error);
    } finally {
        clearPasswordInputs();
        button.disabled = false;
    }
});

$("register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("register-button");
    button.disabled = true;
    $("register-status").textContent = "";
    const email = $("register-email").value.trim();
    const password = $("register-password").value;
    try {
        const passwordIssue = validateNewPassword(password);
        if (passwordIssue) throw new Error(passwordIssue);
        if (password !== $("register-password-confirm").value) {
            throw new Error("两次输入的密码不一致。");
        }
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: { emailRedirectTo: `${window.location.origin}/login.html` }
        });
        if (error) throw error;
        if (data.session) {
            goNext();
            return;
        }
        // 没直接给登录态：一般是开了邮箱确认，等用户点邮件里的链接。
        if (registerEmail() !== email.toLowerCase()) return;
        pendingConfirmEmail = email;
        $("resend-confirm").hidden = false;
        $("register-status").textContent =
            "注册成功。请去邮箱里点确认链接，再回来登录。如果没收到，可以点下面的「重新发送确认邮件」。";
    } catch (error) {
        console.warn("认证请求未完成，请查看页面提示。");
        $("register-status").textContent =
            String(error.message || "").includes("两次输入")
                ? "两次输入的密码不一致，请重新输入。"
                : authErrorMessage(error);
    } finally {
        clearPasswordInputs();
        button.disabled = false;
    }
});

$("register-email").addEventListener("input", () => {
    if (pendingConfirmEmail && registerEmail() !== pendingConfirmEmail.toLowerCase()) {
        pendingConfirmEmail = "";
        $("resend-confirm").hidden = true;
        $("register-status").textContent = "";
    }
});

$("resend-confirm").addEventListener("click", async () => {
    const email = pendingConfirmEmail;
    if (!email || email.toLowerCase() !== registerEmail() || resendBusy) return;
    if (readDeadline(STORAGE_KEY_RESEND_COOLDOWN)) return restoreResendCooldown();
    resendBusy = true;
    stopResendCooldown(false);
    const button = $("resend-confirm");
    button.disabled = true;
    setButtonText(button, '正在重新发送…');
    $("register-status").textContent = "正在重新发送确认邮件…";
    try {
        const { error } = await supabase.auth.resend({
            type: "signup",
            email,
            options: { emailRedirectTo: `${window.location.origin}/login.html` }
        });
        if (error) throw error;
        rememberDeadline(STORAGE_KEY_RESEND_COOLDOWN, Date.now() + mailCooldownMs);
        if (email === pendingConfirmEmail) $("register-status").textContent = "确认邮件已重新发送，请去邮箱里查看。";
    } catch (error) {
        if (email === pendingConfirmEmail) $("register-status").textContent = authErrorMessage(error);
    } finally {
        resendBusy = false;
        restoreResendCooldown();
    }
});

$("forgot-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = forgotEmail();
    if (!email || forgotBusy) return;
    forgotBusy = true;
    stopForgotCooldown(false);
    const button = $("forgot-button");
    button.disabled = true;
    try {
        const key = await forgotKey(email);
        if (email !== forgotEmail() || forgotDeadline(email, key)) return;
        setButtonText(button, '正在请求发送…');
        $("forgot-status").textContent = "";
        const { error } = await supabase.auth.resetPasswordForEmail(
            email,
            { redirectTo: `${window.location.origin}/login.html` }
        );
        if (error) throw error;
        rememberDeadline(key, Date.now() + mailCooldownMs);
        if (email === forgotEmail()) $("forgot-status").textContent =
            "如果这个邮箱注册过，重置密码的邮件已经发出，请去邮箱里点链接回来设置新密码。";
    } catch (error) {
        if (email === forgotEmail()) $("forgot-status").textContent = authErrorMessage(error);
    } finally {
        forgotBusy = false;
        await restoreForgotCooldown();
    }
});

$("recovery-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("recovery-button");
    button.disabled = true;
    $("recovery-status").textContent = "";
    const password = $("recovery-password").value;
    try {
        const passwordIssue = validateNewPassword(password);
        if (passwordIssue) throw new Error(passwordIssue);
        if (password !== $("recovery-password-confirm").value) {
            throw new Error("两次输入的密码不一致。");
        }
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        goNext();
    } catch (error) {
        console.warn("认证请求未完成，请查看页面提示。");
        $("recovery-status").textContent =
            String(error.message || "").includes("两次输入")
                ? "两次输入的密码不一致，请重新输入。"
                : authErrorMessage(error);
    } finally {
        clearPasswordInputs();
        button.disabled = false;
    }
});

async function init() {
    initPasswordToggles();
    if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', () => {
            suspended = true;
            ++forgotRefresh;
            stopForgotCooldown(false);
            stopResendCooldown(false);
            clearPasswordInputs();
        });
        window.addEventListener('pageshow', event => {
            if (!event.persisted) return;
            suspended = false;
            restoreForgotCooldown();
            restoreResendCooldown();
        });
        window.addEventListener('storage', event => {
            if (!event.key || event.key.startsWith(STORAGE_PREFIX_FORGOT_COOLDOWN)) restoreForgotCooldown();
            if (!event.key || event.key === STORAGE_KEY_RESEND_COOLDOWN) restoreResendCooldown();
        });
    }
    $("forgot-email").addEventListener("input", () => {
        $("forgot-status").textContent = "";
        restoreForgotCooldown();
    });
    restoreForgotCooldown();
    restoreResendCooldown();

    const isRecovery = /(^|[#&])type=recovery([&]|$)/.test(window.location.hash);
    if (!isConfigured()) {
        $("login-status").textContent = getConfigError();
        showOnly("login");
        return;
    }
    try {
        supabase = await getSupabase();
    } catch (error) {
        console.warn("认证请求未完成，请查看页面提示。");
        $("login-status").textContent = "无法加载 Supabase 的 JS 库，请检查网络或 CDN 是否可用，刷新后再试。";
        showOnly("login");
        return;
    }
    try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        if (isRecovery && !data.session) {
            $("forgot-status").textContent = "重置链接无效或已经过期，请重新申请重置邮件。";
            showOnly("forgot");
            $("forgot-email").focus();
            return;
        }
        if (isRecovery) {
            showOnly("recovery");
            $("recovery-password").focus();
            return;
        }
        if (data.session) {
            goNext();
            return;
        }
        if (new URLSearchParams(window.location.hash.slice(1)).get("error_code") === "otp_expired") {
            $("login-status").textContent = "邮件链接已过期，请重新申请邮件或返回登录。";
        }
    } catch (error) {
        console.warn("认证请求未完成，请查看页面提示。");
    }
    showOnly("login");
}

init();

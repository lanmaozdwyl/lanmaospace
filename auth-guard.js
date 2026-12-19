// Lanmao Space 书房、学习、备忘录等账号页面共用。公开主页和文章独立加载。
// 登录页地址用网站根目录的绝对路径，这样子目录页面（tools/）也不会跳错。
// 作用：没登录就跳到 login.html，登录成功后跳回原来想打开的页面。
// 这是静态站的前端守卫，只能拦住正常浏览：懂行的人关掉 JS 或直接请求
// 文件还是能看到页面本身。真正敏感的备忘录内容不受影响，因为它是加密
// 后才同步的，解密还要备忘录口令。CDN 加载失败时不锁死页面，只记日志。
// 登录页本身不加载这个文件，避免跳转死循环。

import { getCachedSession, getSupabase, invalidateSessionCache, isConfigured } from './lib/supabase-client.js';
import { avatarDisplay, avatarPublicUrl, fetchProfile } from './lib/avatar.mjs';
import {bindSignOut} from './lib/signout.mjs';

function loginUrl() {
    let loc = window.location;
    try {
        if (window.top && window.top !== window && window.top.location?.origin === window.location.origin) {
            loc = window.top.location;
        }
    } catch {}
    const next = encodeURIComponent(loc.pathname + loc.search + loc.hash);
    return `/login.html?next=${next}`;
}

function replaceTopLocation(path) {
    try {
        if (window.top && window.top !== window && window.top.location?.origin === window.location.origin) {
            window.top.location.replace(path);
            return;
        }
    } catch {}
    window.location.replace(path);
}

async function guard() {
    if (!isConfigured()) return;
    let supabase;
    try {
        supabase = await getSupabase();
    } catch (error) {
        console.error(error);
        return;
    }
    let sessionUserId = null;
    try {
        const { data, error } = await getCachedSession({ client: supabase });
        if (error) throw error;
        if (!data.session) {
            replaceTopLocation(loginUrl());
            return;
        }
        sessionUserId = data.session.user.id;
        try {
            if (window.top?.location?.origin === window.location.origin) {
                window.top.__lanmaoAuthedUserId = sessionUserId;
            }
        } catch {}
    } catch (error) {
        console.error(error);
        return;
    }

    // 已登录：在别的标签页退出时，本页也回到登录页。
    let ended = false;
    const subscription = supabase.auth.onAuthStateChange((event, session) => {
        if (ended) return;
        const changed = session?.user?.id && session.user.id !== sessionUserId;
        if (event === "SIGNED_OUT" || changed || (event === "INITIAL_SESSION" && !session)) {
            ended = true;
            // 切号时不要让旧页面在重新登录前继续接受操作。
            document.documentElement.hidden = true;
            invalidateSessionCache();
            replaceTopLocation(event === "SIGNED_OUT" ? "/login.html" : loginUrl());
        }
    });
    window.addEventListener("pagehide", event => {
        if (!event.persisted) subscription?.data?.subscription?.unsubscribe?.();
    });

    // 已登录：把本人头像填进导航占位（data-header-avatar）；没头像或表还没建好时保持默认 👤。
    fillHeaderAvatar(supabase, sessionUserId).catch((error) => console.error(error));

    bindSignOut(supabase,document,{
        navigate:path=>replaceTopLocation(path),
        onFailure:text=>window.alert(text),
    });

}

async function fillHeaderAvatar(client, userId) {
    const slot = document.querySelector("[data-header-avatar]");
    if (!slot) return;
    let display = null;
    let topWin = null;
    try {
        if (window.top?.location?.origin === window.location.origin) {
            topWin = window.top;
            if (topWin.__lanmaoAvatarCache?.userId === userId) {
                display = topWin.__lanmaoAvatarCache.display;
            }
        }
    } catch {}
    if (!display) {
        let profile = null;
        try {
            if (topWin) {
                let job = topWin.__lanmaoAvatarPromise;
                if (!job || job.userId !== userId) {
                    job = {userId, promise: fetchProfile(client, userId)};
                    topWin.__lanmaoAvatarPromise = job;
                }
                try {
                    profile = await job.promise;
                } finally {
                    if (topWin.__lanmaoAvatarPromise === job) delete topWin.__lanmaoAvatarPromise;
                }
                if (topWin.__lanmaoAuthedUserId !== userId) return;
            } else {
                profile = await fetchProfile(client, userId);
            }
        } catch {
            return;
        }
        display = avatarDisplay(profile);
        if (!display) return;
        try {
            if (topWin) topWin.__lanmaoAvatarCache = { userId, display };
        } catch {}
    }
    slot.replaceChildren();
    if (display.type === "image") {
        const img = document.createElement("img");
        img.src = avatarPublicUrl(client, display.path);
        img.alt = "";
        slot.append(img);
        return;
    }
    slot.style.background = display.color;
    const emoji = document.createElement("span");
    emoji.textContent = display.emoji;
    slot.append(emoji);
}

guard();

import {validateCatalog, productDetails, availabilityLabels} from './lib/catalog.mjs';
// Lanmao Space 商店页：从 products.json 加载商品数据，支持分类筛选和搜索。
// 商品数据与代码分离，修改价格只需编辑 JSON 文件，无需改动 JS。

let catalog = [];
let category = "全部";
let opener = null;
let loadFailed = false;

const grid = document.getElementById("products");
const search = document.getElementById("search");
const filters = document.querySelector(".shop-filters");
const detail = document.getElementById("detail");

async function loadProducts() {
    try {
        const response = await fetch("products.json", {signal: AbortSignal.timeout(15000)});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        catalog = validateCatalog(await response.json());
        document.getElementById("catalog-error").hidden = true;
        loadFailed = false;
        return true;
    } catch (error) {
        console.error("商品数据加载失败：", error);
        catalog = [];
        loadFailed = true;
        document.getElementById("catalog-error").hidden = false;
        return false;
    }
}

function buildCategoryFilters() {
    filters.replaceChildren();
    const categories = ["全部", ...new Set(catalog.map(p => p.category))];
    for (const name of categories) {
        const button = document.createElement("button");
        button.textContent = name;
        button.setAttribute("aria-pressed", String(name === category));
        button.onclick = () => {
            category = name;
            for (const el of filters.children) {
                el.setAttribute("aria-pressed", String(el === button));
            }
            render();
        };
        filters.append(button);
    }
}

function getFilteredProducts() {
    const query = search.value.trim().toLowerCase();
    return catalog.filter(p => {
        const matchesCategory = category === "全部" || p.category === category;
        const matchesSearch = !query || (p.name + " " + p.category).toLowerCase().includes(query);
        return matchesCategory && matchesSearch;
    });
}

function getProductMark(product) {
    if (product.category === "学习") return "D";
    return product.category.slice(0, 1);
}

function priceLabel(product) {
    return product.price === null ? '仅展示' : '¥' + product.price;
}
function createProductCard(product) {
    const card = document.createElement("article");
    card.className = "product";

    if (product.image) {
        const imageWrapper = document.createElement("div");
        imageWrapper.className = "product-image";
        const img = document.createElement("img");
        img.src = product.image;
        img.alt = product.name;
        img.loading = "lazy";
        img.decoding = "async";
        if(product.imageWidth && product.imageHeight){img.width=product.imageWidth;img.height=product.imageHeight;}
        img.onerror=()=>{imageWrapper.textContent=getProductMark(product);imageWrapper.className="product-image image-fallback";};
        imageWrapper.append(img);
        card.append(imageWrapper);
    } else {
        const mark = document.createElement("div");
        mark.className = "mark";
        mark.textContent = getProductMark(product);
        card.append(mark);
    }

    const title = document.createElement("h3");
    title.textContent = product.name;

    const info = document.createElement("p");
    info.textContent = `${product.period} · ${priceLabel(product)}`;

    const button = document.createElement("button");
    button.textContent = product.availability === "unavailable" ? "查看规格" : "了解与咨询 ↗";
    button.setAttribute("aria-label", `查看 ${product.name} 商品详情`);
    button.onclick = () => openDetail(product, button);

    const state = document.createElement("span");
    state.className = "product-availability";
    state.textContent = availabilityLabels[product.availability] || "供货请咨询";

    const badges = document.createElement("div");
    badges.className = "product-badges";
    badges.append(state);
    if (product.warranty) {
        const warranty = document.createElement("span");
        warranty.className = "product-warranty" + (product.warranty === "无质保" ? " no-warranty" : "");
        warranty.textContent = product.warranty;
        badges.append(warranty);
    }

    card.append(title, info, badges, button);
    return card;
}

function openDetail(product, button) {
    opener = button;
    document.getElementById("detail-title").textContent = product.name;
    document.getElementById("detail-category").textContent = product.category;
    document.getElementById("detail-period").textContent = `${product.period} · ${priceLabel(product)}`;
    document.getElementById("detail-note").textContent = product.note;
    const steps=document.querySelector(".detail-purchase");
    if(steps) steps.hidden=product.availability==="unavailable";
    document.getElementById("detail-requirements").textContent = product.requirements || (product.availability === "unavailable" ? "本项暂未开放接单。" : "请在下单前核对商品说明及账号资格。");
    const warrantyText = document.getElementById("detail-warranty-text");
    if (!product.warranty) {
        warrantyText.textContent = "质保与售后范围请在付款前联系店主确认。";
        warrantyText.className = "";
    } else if (product.warranty === "无质保") {
        warrantyText.textContent = "此商品不提供质保与售后，购买前请确认是否接受。";
        warrantyText.className = "warranty-none";
    } else {
        warrantyText.textContent = `${product.warranty}。订阅类商品掉订阅按剩余天数退差价；任何形式的封号不在质保范围内。`;
        warrantyText.className = "";
    }
    const metadata = document.getElementById("detail-metadata");
    metadata.replaceChildren();
    for (const [label, value] of productDetails(product)) {
        const term = document.createElement("dt"), description = document.createElement("dd");
        term.textContent = label; description.textContent = value; metadata.append(term, description);
    }
    document.getElementById("inquiry").href = "https://wpa.qq.com/msgrd?v=3&uin=3126477562&site=qq&menu=yes";
    const ordering = product.availability !== 'unavailable';
    for (const id of ['inquiry','copy-qq-btn','copy-qq-feedback']) document.getElementById(id).hidden = !ordering;
    detail.showModal();
}

function render() {
    // 加载失败时保持失败提示：后续搜索/分类操作不再把空列表说成“0 款商品”，
    // 也不把“没有找到符合条件的商品”与错误提示同时显示。
    const visible = loadFailed ? [] : getFilteredProducts();
    grid.replaceChildren(...visible.map(createProductCard));
    if (loadFailed) return;
    document.getElementById("result-count").textContent = `${visible.length} 款商品`;
    document.getElementById("empty").hidden = visible.length > 0;
}

function renderShowcase() {
    const heroPrice=document.getElementById('hero-price');
    const hero=catalog.find(p=>p.name==='GPT Plus CDK');
    heroPrice.textContent=hero ? priceLabel(hero)+' / 月' : '';
    const shelf=document.getElementById('plan-shelf');
    const choices=catalog.filter(p=>p.category==='Telegram' && p.name.startsWith('Telegram Premium') && p.price!==null);
    const options=document.getElementById('plan-options');
    options.replaceChildren(...choices.map(p=>{
        const button=document.createElement('button');
        button.type='button';
        const duration=document.createElement('span'),amount=document.createElement('strong');
        duration.textContent=p.period;
        amount.textContent=priceLabel(p);
        button.append(duration,amount);
        button.setAttribute('aria-label',p.name+' '+amount.textContent+'，查看详情');
        button.onclick=()=>openDetail(p,button);
        return button;
    }));
    shelf.hidden=!choices.length;
}

async function refreshCatalog() {
    const retry = document.getElementById("catalog-retry");
    retry.disabled = true;
    document.getElementById("result-count").textContent = "正在读取商品…";
    const ok = await loadProducts();
    category = "全部"; buildCategoryFilters(); render(); renderShowcase();
    if (!ok) { document.getElementById("empty").hidden = true; document.getElementById("result-count").textContent = "商品加载失败，请重试。"; }
    retry.disabled = false;
}
async function copyQQNumber() {
    const qq = "3126477562";
    let ok = false;
    try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(qq);
            ok = true;
        }
    } catch (_) {}
    if (!ok && typeof document !== "undefined" && typeof document.createElement === "function") {
        try {
            const ta = document.createElement("textarea");
            ta.value = qq;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            if (document.body?.appendChild) {
                document.body.appendChild(ta);
                ta.select?.();
                ok = document.execCommand?.("copy");
                document.body.removeChild(ta);
            }
        } catch (_) {}
    }
    const btn = document.getElementById("copy-qq-btn");
    const feedback = document.getElementById("copy-qq-feedback");
    if (!ok) {
        if(feedback) feedback.textContent="请手动复制 QQ 号 3126477562。";
        return false;
    }
    if (btn) {
        if (btn.classList?.add) {
            btn.classList.add("copied");
        } else {
            btn.className = (btn.className + " copied").trim();
        }
        btn.textContent = "已复制 QQ 号 (3126477562)";
        setTimeout(() => {
            if (btn) {
                if (btn.classList?.remove) {
                    btn.classList.remove("copied");
                } else {
                    btn.className = btn.className.replace(/\bcopied\b/g, "").trim();
                }
                btn.textContent = "复制 QQ 号 (3126477562)";
            }
        }, 2500);
    }
    if (feedback) {
        feedback.textContent = "已复制 QQ 号：3126477562，打开 QQ 搜索即可添加店主咨询。";
        setTimeout(() => {
            if (feedback) {
                feedback.textContent = "接单 QQ：3126477562。若无法打开 QQ，请在 QQ 中搜索此号码添加，备注商品名称。";
            }
        }, 4000);
    }
    return ok;
}

async function init() {
    document.getElementById("catalog-retry").onclick = refreshCatalog;
    await refreshCatalog();
    const featured=document.getElementById("featured-product");
    if(featured) featured.onclick=event=>{
        const item=catalog.find(p=>p.name==="GPT Plus CDK");
        if(item){event.preventDefault();openDetail(item,featured);}
    };
    search.addEventListener("input", render);
    document.getElementById("close").onclick = () => detail.close();
    detail.addEventListener("close", () => opener?.focus());
    detail.addEventListener("click", (e) => {
        if (e.target !== detail) return;
        if (typeof detail.getBoundingClientRect !== "function") return;
        const rect = detail.getBoundingClientRect();
        const isOutside = (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
        );
        if (isOutside) {
            detail.close();
        }
    });
    const copyBtn = document.getElementById("copy-qq-btn");
    if (copyBtn) copyBtn.onclick = copyQQNumber;
}

init();

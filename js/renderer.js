//./js/renderer.js

import { dictionary } from '../data/dictionary.js'; // You'll need the data too!
import { getUniqueCategories } from './utils.js';
import { buildFilterMenu, currentFilter } from './filter.js';

/**
 * Creates the individual content blocks based on its type
 */
function createMediaBlock(item, lang) {
    switch (item.type) {
        case 'video':  return createVideoBlock(item, lang);
        case 'image':  return createImageBlock(item, lang);
        case 'text':   return createTextBlock(item, lang);
        case 'vimeo':  return createVimeoBlock(item, lang);
        default:
            console.warn(`Renderer: type "${item.type}" does not exist.`);
            return ''; // Return empty string to avoid "undefined" in HTML
    }
}

function createTextBlock(item, lang) {
    return `
        <div class="project-block text-block">
            <p>${item.text[lang]}</p>
        </div>
    `;
}

function createVideoBlock(item, lang) {
    const caption = item.caption[lang] ? `<p class="caption">${item.caption[lang]}</p>` : '';
    return `
        <div class="project-block video-block">
            <div class="video-wrapper">
                <video src="${item.url}"
                    autoplay
                    muted
                    loop
                    playsinline></video>
                <button class="mute-toggle" type="button" aria-pressed="false" aria-label="Unmute video">
                    <svg class="icon-muted" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.42.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 003.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/></svg>
                    <svg class="icon-unmuted" viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/></svg>
                </button>
            </div>
            ${caption}
        </div>
    `;
}

/**
 * Embeds a Vimeo video (item.id = the number at the end of the vimeo.com URL).
 * Uses Vimeo's own player, so it has sound/fullscreen controls and no mute button of ours.
 */
function createVimeoBlock(item, lang) {
    const caption = item.caption?.[lang] ? `<p class="caption">${item.caption[lang]}</p>` : '';
    const src = `https://player.vimeo.com/video/${item.id}?title=0&byline=0&portrait=0&dnt=1`;
    return `
        <div class="project-block vimeo-block">
            <div class="vimeo-wrapper">
                <iframe src="${src}"
                    frameborder="0"
                    allow="autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media"
                    referrerpolicy="strict-origin-when-cross-origin"
                    allowfullscreen
                    loading="lazy"></iframe>
            </div>
            ${caption}
        </div>
    `;
}

/**
 * Wires up click handlers for the custom mute/unmute buttons on project-page videos.
 * Must run after the HTML above is injected into the DOM (innerHTML doesn't carry listeners).
 */
function initMuteButtons(container) {
    const wrappers = container.querySelectorAll('.video-wrapper');

    wrappers.forEach(wrapper => {
        const video = wrapper.querySelector('video');
        const btn = wrapper.querySelector('.mute-toggle');
        if (!video || !btn) return;

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            video.muted = !video.muted;
            const isUnmuted = !video.muted;
            btn.setAttribute('aria-pressed', String(isUnmuted));
            btn.setAttribute('aria-label', isUnmuted ? 'Mute video' : 'Unmute video');
        });

        // Touch/mobile: tapping the video reveals the button (CSS :hover
        // doesn't apply); tapping the video again hides it. Tapping the
        // button itself is left alone so it doesn't fight with the click above.
        wrapper.addEventListener('touchstart', (e) => {
            if (btn.contains(e.target)) return;
            const isShown = wrapper.classList.contains('show-controls');
            wrappers.forEach(w => w.classList.remove('show-controls'));
            if (!isShown) wrapper.classList.add('show-controls');
        }, { passive: true });
    });
}

function createImageBlock(item, lang){
    const caption = item.caption[lang] ? `<p class="caption">${item.caption[lang]}</p>` : '';
    return `
        <div class="project-block image-block">
            <img src="${item.url}" alt="" loading="lazy">
            ${caption}
        </div>
    `;
}

/**
 * Which collection the current URL belongs to ('work' | 'digital-art' | 'tools').
 * Used both for the card links and for the "back" link on a project page.
 */
export function getBasePath(path = window.location.pathname) {
    if (path.includes('digital-art')) return 'digital-art';
    if (path.includes('tools')) return 'tools';
    return 'work';
}

/**
 * Creates the HTML for a project card (the "Molecule")
 *
 * Ferramentas (data.url) sao arquivos reais servidos pelo Github Pages, e nao
 * rotas da SPA: o link aponta direto para a pasta da ferramenta e abre em uma
 * nova aba. O handler de cliques em js/app.js ignora links com target="_blank",
 * entao o roteador nao intercepta esse link.
 */
export function createProjectCard(data, slug, lang, basePath) {
    // Ensure we are using the correct property for the video source
    const videoSrc = data.preview;

    const isExternal = Boolean(data.url);
    const href = isExternal ? data.url : `/${basePath}/${slug}`;
    const linkAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';

    return `
        <div class="project-card" data-slug="${slug}">
            <a href="${href}"${linkAttrs}>
                <div class="media-container ${basePath}">
                    <img src="${data.thumbnail}" alt="${data.title[lang]}" loading="lazy">
                    ${videoSrc ? `
                        <video
                            src="${videoSrc}"
                            loop
                            muted
                            playsinline
                            autoplay
                            preload="auto">
                        </video>` : ''}
                </div>
                <div class="project-info">
                    <span class="year">${data.year}</span>
                    <h3>${data.title[lang]}</h3>
                    <div class="categories">
                        ${data.categories.map(cat => `
                            <span>${dictionary.categories[cat] ? dictionary.categories[cat][lang] : cat}</span>
                        `).join('')}
                    </div>
                    ${data.description ? `<p class="card-description">${data.description[lang]}</p>` : ''}
                    ${isExternal ? `<span class="card-launch">${dictionary.ui["open-tool"][lang]} ↗</span>` : ''}
                </div>
            </a>
        </div>
    `;
}

/**
 * Renders a grid of projects (the "Organism")
 */
export function renderGrid(container, list, filter, lang) {
    const target = typeof container === 'string' 
        ? document.getElementById(container) 
        : container;

    if (!target) return;

    const basePath = getBasePath();

    // 1. Ensure the target element ITSELF has the grid class
    target.className = 'projects-grid'; 
    target.innerHTML = ''; 

    // 2. Filter logic [cite: 147]
    const entries = Object.entries(list);
    const filteredEntries = filter 
        ? entries.filter(([slug, data]) => data.categories.includes(filter))
        : entries;

    // 3. Inject cards directly into the target [cite: 135]
    if (filteredEntries.length === 0) {
        target.innerHTML = `<p class="no-results">No projects found.</p>`;
    } else {
        target.innerHTML = filteredEntries
            .map(([slug, data]) => createProjectCard(data, slug, lang, basePath))
            .join('');
    }
}

export function renderFilterableGrid(container, list, lang) {
    const target = typeof container === 'string' ? document.getElementById(container) : container;
    if (!target) return;

    // Create the structure [cite: 32]
    target.innerHTML = `
        <section class="filterable-page">
            <header class="filter-container" id="filter-menu-target"></header>
            <div id="grid-results-target"></div>
        </section>
    `;

    const categories = getUniqueCategories(list);
    buildFilterMenu(document.getElementById('filter-menu-target'), categories, lang, list);

    console.log("Current filter state on render:", currentFilter);

    const activeFilter = currentFilter === 'all' ? null : currentFilter;
    // Initial render targets the div we just created

    console.log(`Initial render with filter: ${activeFilter}`);

    renderGrid(document.getElementById('grid-results-target'), list, activeFilter, lang);
}

export function renderHome(container, lang) {
    if (!container) return;

    // The wordmark itself is rendered by the interactive 3D grass background
    // (see js/grass-background.js), so the hero here is just the supporting
    // copy + Work entry point overlaid on top of it.
    container.innerHTML = `
        <section class="home-hero">
            <div class="hero-content">
                <p class="tagline">${dictionary.ui.tagline[lang]}</p>
                <p class="intro-phrase">Judd Buchanan</p>
                <div class="home-actions">
                    <a href="/work" class="home-cta">
                        ${dictionary.ui.work[lang]} →
                    </a>
                    <a href="/digital-art" class="home-cta">
                        ${dictionary.ui["digital-art"][lang]} →
                    </a>
                    <a href="/tools" class="home-cta">
                        ${dictionary.ui.tools[lang]} →
                    </a>
                </div>
            </div>
        </section>
    `;
}

// js/renderer.js
export function renderAbout(container, lang) {
    
    container.innerHTML = `
        <section class="about-page">
            <div class="about-grid">
                <article class="bio">
                    <video src="https://res.cloudinary.com/diizbqlsj/video/upload/v1779045075/profile-pic_ye3foc.mp4"
                    autoplay
                    muted
                    loop
                    playsinline></video>
                    <h2>${dictionary.ui.about[lang]}</h2>
                    <p class="bio">
                        ${dictionary.ui.bio[lang]}
                    </p>
                    <a href="/Curriculum%20Vitae%20Judd.pdf" target="_blank" rel="noopener" class="btn-primary">
                        ${dictionary.ui.cv[lang]}
                        <span class="arrow">→</span>
                    </a>
                </article>

                <div class="about-contact">
                    <h3>${dictionary.ui.contact[lang]}</h3>
                    
                    <form action="https://api.web3forms.com/submit" method="POST" class="contact-form">
                        <input type="hidden" name="access_key" value="9f229f4a-913d-467b-9ccf-0769f564300a">

                        <div class="form-group">
                            <input type="text" name="name" placeholder="${dictionary.ui.placeholder_name[lang]}" required>
                        </div>
                        <div class="form-group">
                            <input type="email" name="email" placeholder="${dictionary.ui.placeholder_email[lang]}" required>
                        </div>
                        <div class="form-group">
                            <textarea name="message" placeholder="${dictionary.ui.placeholder_message[lang]}" rows="5" required></textarea>
                        </div>
                        
                        <button type="submit" class="btn-primary">
                            ${dictionary.ui.send[lang]}
                            <span class="arrow">→</span>
                        </button>
                    </form>
                </div>
            </div>
        </section>
    `;
}

/**
 * Builds the entire Project Page HTML
 */
export function renderProjectPage(container, project, lang) {
    if (!project) return;

    const backPath = window.location.pathname.includes('digital-art') ? '/digital-art' : '/work';

    const creditsEntries = Object.entries(project.credits || {});
    const creditsHTML = creditsEntries.length ? `
        <footer class="project-footer">
            <div class="project-credits">
                ${creditsEntries.map(([key, value]) => `
                    <div class="credit-row">
                        <span class="credit-key">${dictionary.roles?.[key]?.[lang] ?? formatCreditKey(key)}</span>
                        ${key === 'link' 
                            ? `<a class="credit-value credit-link" href="${value}" target="_blank" rel="noopener noreferrer">↗ ${value}</a>`
                            : `<span class="credit-value">${value}</span>`
                        }
                    </div>
                `).join('')}
            </div>
            <a href="${backPath}" class="back-link">← ${dictionary.ui["back"][lang]}</a>
        </footer>
    ` : `
        <footer class="project-footer">
            <a href="${backPath}" class="back-link">← ${dictionary.ui["back"][lang]}</a>
        </footer>
    `;

    container.innerHTML = `
        <article class="project-detail">
            <header class="project-header">
                <h1>${project.title[lang]}</h1>
                <div class="project-meta">
                    <span>${project.year}</span>
                    ${project.credits.agency ? `<span>${project.credits.agency}</span>`: ''}
                </div>
            </header>

            <section class="project-content">
                ${project.content.map(item => createMediaBlock(item, lang)).join('')}
            </section>
            ${creditsHTML}
        </article>
    `;

    initMuteButtons(container);
}

function formatCreditKey(key) {
    return key
        .replace(/-/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase());
}

export function renderNav(lang) {
    const nav = document.getElementById('main-nav');
    if (!nav) return;

    // 1. If the nav is totally empty (first load), build the structure
    if (nav.innerHTML.trim() === "") {
        nav.innerHTML = `
            <svg class="glitch-svg-defs">
                <defs>
                    <filter id="glitch-filter" x="-20%" y="-20%" width="140%" height="140%">
                        <feTurbulence type="fractalNoise" baseFrequency="0" numOctaves="1" result="noise" id="turbulence"/>
                        <feDisplacementMap in="SourceGraphic" in2="noise" scale="0" id="displacement" />
                    </filter>
                </defs>
            </svg>
            <div class="nav-container">
                <a href="/" class="logo">be a stereotype</a>
                <div class="nav-links">
                    <a href="/work" data-key="work"></a>
                    <a href="/digital-art" data-key="digital-art"></a>
                    <a href="/tools" data-key="tools"></a>
                    <a href="/about" data-key="about"></a>
                </div>
                <div class="nav-right">
                    <button class="invite-btn" id="invite-btn" type="button" aria-pressed="false"></button>
                    <div class="lang-toggle">
                        <button onclick="changeLang('en')" data-lang="en">EN</button>
                        <button onclick="changeLang('pt')" data-lang="pt">PT</button>
                        <button onclick="changeLang('fr')" data-lang="fr">FR</button>
                    </div>
                    <button class="hamburger" id="hamburger-btn" aria-label="Menu" aria-expanded="false">
                        <span></span>
                        <span></span>
                        <span></span>
                    </button>
                </div>
            </div>
            <div class="mobile-menu" id="mobile-menu">
                <div class="mobile-nav-links">
                    <a href="/work" data-key="work"></a>
                    <a href="/digital-art" data-key="digital-art"></a>
                    <a href="/tools" data-key="tools"></a>
                    <a href="/about" data-key="about"></a>
                </div>
                <div class="mobile-lang-toggle">
                    <button onclick="changeLang('en')" data-lang="en">EN</button>
                    <button onclick="changeLang('pt')" data-lang="pt">PT</button>
                    <button onclick="changeLang('fr')" data-lang="fr">FR</button>
                </div>
            </div>
        `;

        // Hamburger listeners — só roda uma vez junto com a construção do HTML
        const btn = document.getElementById('hamburger-btn');
        const menu = document.getElementById('mobile-menu');

        btn.addEventListener('click', () => {
            const isOpen = menu.classList.toggle('is-open');
            btn.classList.toggle('is-open', isOpen);
            btn.setAttribute('aria-expanded', isOpen);
        });

        // close the hamburguer menu when click links
        menu.querySelectorAll('a').forEach(link => {
            link.addEventListener('click', () => {
                menu.classList.remove('is-open');
                btn.classList.remove('is-open');
                btn.setAttribute('aria-expanded', false);
            });
        });

        // close the hamburguer menu when click on lang
        menu.querySelectorAll('button').forEach(link => {
            link.addEventListener('click', () => {
                menu.classList.remove('is-open');
                btn.classList.remove('is-open');
                btn.setAttribute('aria-expanded', false);
            });
        });
    }

    // 2. Update TEXT and active state — roda sempre (troca de lang/página)
    const allNavLinks = nav.querySelectorAll('.nav-links a, .mobile-nav-links a');
    allNavLinks.forEach(a => {
        const key = a.getAttribute('data-key');
        const href = a.getAttribute('href');
        // Tira a barra final para que /tools/ (URL real de pasta servida pelo
        // Github Pages) tambem case com o href /tools do menu.
        const path = window.location.pathname.replace(/\/+$/, '') || '/';

        const newText = dictionary.ui[key][lang];
        if (a.textContent !== newText) a.textContent = newText;

        if (path === href) {
            a.classList.add('active');
        } else {
            a.classList.remove('active');
        }
    });

    // 3. Update active lang buttons — roda sempre
    nav.querySelectorAll('.lang-toggle button, .mobile-lang-toggle button').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-lang') === lang);
    });
}
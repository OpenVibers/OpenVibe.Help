/*
 * The answer page's motion (/citation-needed, 12-17): the numbers count up once, and each claim card comes in, gets its
 * verdict stamped and, when the claim is false, its quote struck through, as it scrolls into view. Without script, or
 * with motion off, everything is simply shown.
 */
(function () {
    'use strict';
    const root = document.documentElement;
    const off = root.getAttribute('data-ov-motion') === 'off' || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const page = document.querySelector('.cn');
    if (!page) return;
    if (off) { page.classList.add('cn-still'); return; }
    page.classList.add('cn-anim');

    // The scoreboard counts up from zero, once.
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    for (const b of page.querySelectorAll('[data-count]')) {
        const to = Number(b.getAttribute('data-count')) || 0;
        const start = performance.now(), ms = 900 + Math.min(600, to * 8);
        b.textContent = '0';
        const step = (now) => {
            const t = Math.min(1, (now - start) / ms);
            b.textContent = String(Math.round(ease(t) * to));
            if (t < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }

    // Each claim, as it comes into view.
    const cards = page.querySelectorAll('.cn-claim, .cn-q, .cn-right li');
    if (typeof IntersectionObserver !== 'function') { cards.forEach((c) => c.classList.add('is-in')); return; }
    const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            e.target.classList.add('is-in');
            io.unobserve(e.target);
        }
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.15 });
    cards.forEach((c) => io.observe(c));
})();

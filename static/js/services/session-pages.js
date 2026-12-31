/**
 * The pages of one imaging session and of one processing set. Each kind has a browser tab of its
 * own, which is used again for the next one. Links to the other pages go back to the main tab.
 * Also tells the other open tabs when data has changed.
 */
const SessionPages = (() => {
    const mainTab = 'astrocat-main';  // the name that app.js gives the dashboard's tab
    const tabOf = (kind) => `astrocat-${kind}`;
    const channel = window.BroadcastChannel ? new BroadcastChannel('astrocat') : null;
    let sending = null, picture = false;

    // list: the filters of the list it's opened from, for the previous and next buttons
    function address(kind, id, list = {}) {
        const params = new URLSearchParams({ id });
        for (const [key, value] of Object.entries(list)) if (value) params.set(key, value);
        return `/${kind}?${params}`;
    }

    function go(url, tab) {
        document.getElementById('open-page')?.remove();
        const page = window.open(url, tab);
        if (page) page.focus();
        else offer(url, tab);
    }

    // An open dashboard changes to the page by itself, and keeps what was filled in on it
    function openMain(url) {
        if (window.name === mainTab) { window.location.href = url; return; }
        document.getElementById('open-page')?.remove();
        const page = window.open('', mainTab);
        if (!page) { offer(url, mainTab); return; }
        try {
            if (page.showAddress) page.showAddress(url);
            else page.location.href = url;
        } catch {  // the tab has gone to another website
            page.location.href = url;
        }
        page.focus();
    }

    // Browsers can block a new tab when the click was too long ago
    function offer(url, tab) {
        const bar = document.createElement('div');
        bar.id = 'open-page';
        bar.setAttribute('role', 'alert');
        const link = Object.assign(document.createElement('a'), { href: url, target: tab, textContent: 'Open it' });
        const close = Object.assign(document.createElement('button'), { type: 'button', textContent: '×', onclick: () => bar.remove() });
        close.setAttribute('aria-label', 'Close');
        bar.append('Your browser blocked the new tab. ', link, close);
        document.body.appendChild(bar);
    }

    // Links to these pages also bring their tab to the front. With Ctrl or the middle button they open another tab
    document.addEventListener('click', (event) => {
        const link = event.target.closest?.('a[target^="astrocat-"]');
        if (!link || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (link.target === mainTab) openMain(link.href);
        else go(link.href, link.target);
    }, true);

    return {
        address,
        tabOf,
        mainTab,
        openMain,
        open: (kind, id, list) => go(address(kind, id, list), tabOf(kind)),

        // Several changes at once are sent as one
        changed(options = {}) {
            picture ||= !!options.picture;
            clearTimeout(sending);
            sending = setTimeout(() => { channel?.postMessage({ picture }); picture = false; }, 200);
        },

        // A tab in the background waits until it's looked at
        onChange(refresh) {
            let waiting = null;
            const run = () => {
                if (!waiting || document.hidden) return;
                const change = waiting;
                waiting = null;
                refresh(change);
            };
            channel?.addEventListener('message', ({ data }) => { waiting = { picture: !!(data.picture || waiting?.picture) }; run(); });
            document.addEventListener('visibilitychange', run);
        },
    };
})();

window.SessionPages = SessionPages;

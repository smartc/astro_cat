/**
 * Handles a login that ends while a page is open. Loaded by every page.
 * Goes to the login page, but stays if there may be unsaved text on this page.
 * Covers fetch, and axios through XMLHttpRequest.
 */
(function () {
    let leaving = false;
    let typed = false;
    let bar = null;

    document.addEventListener('input', () => { typed = true; }, true);

    function loginEnded(method) {
        if (leaving) return;
        const saving = (method || 'GET').toUpperCase() !== 'GET';
        if (saving || typed) {
            showBar();
            if (saving) alert('You are no longer logged in, so this was not saved. Use the "Log in" link at the top of the page, then try again.');
            return;
        }
        leaving = true;
        const page = window.top.location;
        page.href = '/login?next=' + encodeURIComponent(page.pathname + page.search);
    }

    function showBar() {
        if (bar) return;
        bar = document.createElement('div');
        bar.id = 'login-ended';
        bar.setAttribute('role', 'alert');
        bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:10000;padding:12px;text-align:center;background:#b91c1c;color:#fff;font-family:sans-serif';
        bar.innerHTML = 'You are no longer logged in. <a href="/login" target="_blank" style="color:#fff;font-weight:bold;text-decoration:underline">Log in</a> in a new tab, then come back here. Your text is still on this page.';
        document.body.appendChild(bar);
    }

    // Coming back from the other tab
    window.addEventListener('focus', async () => {
        if (!bar) return;
        const status = await originalFetch('/api/auth/status').then(response => response.json()).catch(() => ({}));
        if (status.username && bar) {
            bar.remove();
            bar = null;
        }
    });

    const originalFetch = window.fetch;
    window.fetch = async function (resource, options) {
        const response = await originalFetch.apply(this, arguments);
        if (response.headers.get('X-Login-Required')) {
            loginEnded((options && options.method) || (resource && resource.method));
        }
        return response;
    };

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method) {
        this.addEventListener('load', () => {
            if (this.status === 401 && this.getResponseHeader('X-Login-Required')) loginEnded(method);
        });
        return originalOpen.apply(this, arguments);
    };

    window.logOut = async function () {
        await originalFetch('/api/auth/logout', { method: 'POST' });
        window.top.location.href = '/login';
    };
})();

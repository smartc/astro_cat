/**
 * Goes to the login page when the server says the login has ended.
 * Loaded by every page. Covers fetch, and axios through XMLHttpRequest.
 */
(function () {
    let handled = false;

    function loginEnded(method) {
        if (handled) return;
        if ((method || 'GET').toUpperCase() !== 'GET') {
            // Stay on the page, so that text being saved isn't lost
            alert('You are no longer logged in, so this was not saved. Log in from another tab, then try again here.');
            return;
        }
        handled = true;
        const page = window.top.location;
        page.href = '/login?next=' + encodeURIComponent(page.pathname + page.search);
    }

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

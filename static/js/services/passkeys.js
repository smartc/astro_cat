/**
 * Passkeys - asks the browser to make or use one
 */
const Passkeys = {
    // Browsers only allow passkeys over HTTPS (or localhost), and not on a bare IP address
    supported() {
        return window.isSecureContext && !!window.PublicKeyCredential
            && !/^[\d.]+$|^\[/.test(window.location.hostname);
    },

    async add(name) {
        const options = await this._post('/api/auth/passkeys/new');
        options.challenge = this._toBytes(options.challenge);
        options.user.id = this._toBytes(options.user.id);
        (options.excludeCredentials || []).forEach(item => { item.id = this._toBytes(item.id); });
        const credential = await navigator.credentials.create({ publicKey: options });
        return this._post('/api/auth/passkeys', { name, credential: this._toJson(credential) });
    },

    async logIn() {
        const options = await this._post('/api/auth/passkeys/login/options');
        options.challenge = this._toBytes(options.challenge);
        const credential = await navigator.credentials.get({ publicKey: options });
        return this._post('/api/auth/passkeys/login', { credential: this._toJson(credential) });
    },

    // Text for an error from add() or logIn(). Empty if the user cancelled.
    describe(error) {
        if (error.name === 'NotAllowedError' || error.name === 'AbortError') return '';
        if (error.name === 'InvalidStateError') return 'This device already has a passkey for AstroCat.';
        return error.fromServer ? error.message : 'Something went wrong with the passkey. Please try again.';
    },

    async _post(url, body) {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok) return data;
        const error = new Error(typeof data.detail === 'string' ? data.detail : 'Something went wrong. Please try again.');
        error.fromServer = true;
        throw error;
    },

    _toBytes(text) {
        const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
        return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    },

    _toText(buffer) {
        const text = Array.from(new Uint8Array(buffer), byte => String.fromCharCode(byte)).join('');
        return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },

    _toJson(credential) {
        const response = {};
        for (const key of ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle']) {
            if (credential.response[key]) response[key] = this._toText(credential.response[key]);
        }
        return { id: credential.id, rawId: this._toText(credential.rawId), type: credential.type, response };
    }
};

window.Passkeys = Passkeys;

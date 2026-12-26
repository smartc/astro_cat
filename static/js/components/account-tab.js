/**
 * Account Tab Component
 * Change your password, and add or remove passkeys
 */

const AccountTab = {
    data() {
        return {
            username: '',
            minPasswordLength: null,
            password: { current: '', new: '', repeat: '' },
            passwordFields: [
                { name: 'current', label: 'Current password' },
                { name: 'new', label: 'New password' },
                { name: 'repeat', label: 'Repeat new password' }
            ],
            passwordMessage: '',
            passwordFailed: false,
            changingPassword: false,
            passkeys: [],
            passkeysSupported: Passkeys.supported(),
            passkeyName: '',
            passkeyMessage: '',
            addingPasskey: false,
            sessions: [],
            sessionMessage: '',
            renamingId: null,
            newName: ''
        };
    },

    computed: {
        icons() {
            return window.Icons;
        }
    },

    template: `
        <div class="space-y-6">
            <div class="bg-white rounded-lg shadow p-6">
                <h1 class="text-2xl font-bold mb-2">Account</h1>
                <p class="text-gray-600">Logged in as <strong>{{ username }}</strong></p>
            </div>

            <form class="bg-white rounded-lg shadow p-6" @submit.prevent="changePassword">
                <h2 class="text-xl font-semibold mb-2">Password</h2>
                <p class="text-sm text-gray-600 mb-4">A new password needs at least {{ minPasswordLength }} characters, and logs you out everywhere else.</p>
                <input type="text" :value="username" autocomplete="username" hidden>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div v-for="field in passwordFields" :key="field.name">
                        <label :for="'password-' + field.name" class="block text-sm font-medium text-gray-700 mb-1">{{ field.label }}</label>
                        <input
                            :id="'password-' + field.name"
                            v-model="password[field.name]"
                            type="password"
                            required
                            :autocomplete="field.name === 'current' ? 'current-password' : 'new-password'"
                            class="w-full px-3 py-2 border border-gray-300 rounded">
                    </div>
                </div>
                <div class="mt-4 flex items-center">
                    <button type="submit" :disabled="changingPassword" class="px-4 py-2 rounded font-medium bg-blue-600 text-white hover:bg-blue-700">Change Password</button>
                    <p v-if="passwordMessage" class="text-sm ml-3" :class="passwordFailed ? 'text-red-600' : 'text-green-700'" role="status">{{ passwordMessage }}</p>
                </div>
            </form>

            <div class="bg-white rounded-lg shadow px-6 py-4">
                <h2 class="text-xl font-semibold mb-2">Passkeys</h2>
                <p class="text-sm text-gray-600 mb-3">Log in with your fingerprint, face, PIN or security key. A passkey only works on the address you add it on. Your password keeps working too.</p>
                <ul v-if="passkeys.length" class="space-y-2 mb-3 max-w-xl">
                    <li v-for="passkey in passkeys" :key="passkey.id" class="px-3 py-2 flex items-center bg-gray-50 border border-gray-300 rounded">
                        <span v-html="icons.key" class="flex-shrink-0 text-blue-600 mr-3"></span>
                        <div class="flex-1 min-w-0">
                            <p class="text-sm font-semibold text-gray-800 break-words">{{ passkey.name }}</p>
                            <p class="text-xs text-gray-500 break-words">{{ passkey.hostname }} · Added {{ formatDate(passkey.created_at) }} · {{ passkey.last_used_at ? 'Last used ' + formatDate(passkey.last_used_at) : 'Not used yet' }}</p>
                        </div>
                        <button type="button" @click="removePasskey(passkey)" :aria-label="'Remove ' + passkey.name"
                                class="flex-shrink-0 ml-3 px-3 py-1 text-sm text-red-600 bg-white border border-gray-300 rounded hover:bg-red-50">Remove</button>
                    </li>
                </ul>
                <div v-if="passkeysSupported" class="flex flex-wrap items-center gap-3">
                    <input v-model="passkeyName" type="text" maxlength="100" aria-label="Name for the new passkey"
                           placeholder="Name, such as My phone" @keydown.enter.prevent="addPasskey"
                           class="px-3 py-2 border border-gray-300 rounded">
                    <button type="button" @click="addPasskey" :disabled="addingPasskey" class="px-4 py-2 rounded font-medium bg-blue-600 text-white hover:bg-blue-700">Add Passkey</button>
                </div>
                <p v-else class="text-sm text-gray-600">To add a passkey, open AstroCat at its HTTPS address.</p>
                <p v-if="passkeyMessage" class="text-sm mt-2 text-red-600" role="status">{{ passkeyMessage }}</p>
            </div>

            <div class="bg-white rounded-lg shadow px-6 py-4">
                <h2 class="text-xl font-semibold mb-2">Where you're logged in</h2>
                <p class="text-sm text-gray-600 mb-3">If you don't recognize one, log it out and change your password.</p>
                <ul class="space-y-2 mb-3 max-w-xl">
                    <li v-for="session in sessions" :key="session.id" class="px-3 py-2 bg-gray-50 border border-gray-300 rounded">
                        <form v-if="renamingId === session.id" @submit.prevent="renameSession(session)" class="flex flex-wrap items-center gap-3">
                            <input v-model="newName" type="text" maxlength="100" aria-label="Name for this browser" @keydown.esc="renamingId = null"
                                   :placeholder="describeBrowser(session.user_agent)" class="flex-1 min-w-0 px-3 py-1 text-sm border border-gray-300 rounded">
                            <button type="submit" class="px-3 py-1 text-sm rounded bg-blue-600 text-white hover:bg-blue-700">Save</button>
                            <button type="button" @click="renamingId = null" class="px-3 py-1 text-sm text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50">Cancel</button>
                        </form>
                        <div v-else class="flex flex-wrap items-center justify-end gap-2">
                            <!-- The buttons go below the text if there is less room than this -->
                            <div class="flex items-center min-w-0" style="flex: 1 1 15rem">
                                <span v-html="icons.monitor" class="flex-shrink-0 text-blue-600 mr-3"></span>
                                <div class="flex-1 min-w-0">
                                    <p class="text-sm font-semibold text-gray-800 break-words" :title="session.user_agent">{{ session.name || describeBrowser(session.user_agent) }}<span v-if="session.current" class="ml-2 font-normal text-green-700">This browser</span></p>
                                    <p class="text-xs text-gray-500 break-words"><template v-if="session.name">{{ describeBrowser(session.user_agent) }} · </template>{{ session.address || 'Unknown address' }} · Logged in {{ formatDate(session.created_at) }}<template v-if="!session.current"> · Last used {{ formatTime(session.last_used_at) }}</template></p>
                                </div>
                            </div>
                            <button type="button" @click="startRenaming(session)" :aria-label="'Rename ' + (session.name || describeBrowser(session.user_agent))"
                                    class="px-3 py-1 text-sm text-gray-700 bg-white border border-gray-300 rounded hover:bg-gray-50">Rename</button>
                            <button v-if="!session.current" type="button" @click="logOutSession(session)" :aria-label="'Log out ' + (session.name || describeBrowser(session.user_agent))"
                                    class="px-3 py-1 text-sm text-red-600 bg-white border border-gray-300 rounded hover:bg-red-50">Log out</button>
                        </div>
                    </li>
                </ul>
                <button v-if="sessions.length > 1" type="button" @click="logOutOthers" class="px-3 py-1 text-sm text-red-600 bg-white border border-gray-300 rounded hover:bg-red-50">Log out everywhere else</button>
                <p v-if="sessionMessage" class="text-sm mt-2 text-red-600" role="status">{{ sessionMessage }}</p>
            </div>
        </div>
    `,

    methods: {
        async loadUsername() {
            const response = await axios.get('/api/auth/status');
            this.username = response.data.username;
            this.minPasswordLength = response.data.min_password_length;
        },

        async loadPasskeys() {
            this.passkeys = (await axios.get('/api/auth/passkeys')).data;
        },

        async addPasskey() {
            this.passkeyMessage = '';
            this.addingPasskey = true;
            try {
                await Passkeys.add(this.passkeyName);
                this.passkeyName = '';
                await this.loadPasskeys();
            } catch (error) {
                this.passkeyMessage = Passkeys.describe(error);
            } finally {
                this.addingPasskey = false;
            }
        },

        async removePasskey(passkey) {
            if (!confirm(`Remove the passkey "${passkey.name}"? You won't be able to log in with it any more.`)) return;
            this.passkeyMessage = '';
            try {
                await axios.delete(`/api/auth/passkeys/${passkey.id}`);
                await this.loadPasskeys();
            } catch (error) {
                this.passkeyMessage = error.response?.data?.detail || 'Failed to remove the passkey';
            }
        },

        async loadSessions() {
            this.sessions = (await axios.get('/api/auth/sessions')).data;
        },

        async updateSessions(request) {
            this.sessionMessage = '';
            try {
                await request;
            } catch (error) {
                this.sessionMessage = error.response?.data?.detail || 'Something went wrong. Please try again.';
            }
            await this.loadSessions();
        },

        startRenaming(session) {
            this.renamingId = session.id;
            this.newName = session.name || '';
            this.$nextTick(() => document.querySelector('[aria-label="Name for this browser"]').focus());
        },

        renameSession(session) {
            this.renamingId = null;
            return this.updateSessions(axios.put(`/api/auth/sessions/${session.id}/name`, { name: this.newName }));
        },

        logOutSession(session) {
            return this.updateSessions(axios.delete(`/api/auth/sessions/${session.id}`));
        },

        logOutOthers() {
            return this.updateSessions(axios.post('/api/auth/sessions/log-out-others'));
        },

        // Such as "Firefox on Windows". The order matters: Edge also says it is Chrome, for example.
        describeBrowser(userAgent) {
            const find = names => (names.find(([pattern]) => pattern.test(userAgent || '')) || [])[1];
            const browser = find([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'],
                [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
            const system = find([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'],
                [/CrOS/, 'ChromeOS'], [/Mac OS X/, 'Mac'], [/Linux/, 'Linux']]);
            return (browser || 'Unknown browser') + (system ? ` on ${system}` : '');
        },

        formatTime(date) {
            return new Date(date).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
        },

        formatDate(date) {
            return new Date(date).toLocaleDateString();
        },

        async changePassword() {
            this.passwordFailed = this.password.new !== this.password.repeat;
            this.passwordMessage = this.passwordFailed ? "The new passwords don't match" : '';
            if (this.passwordFailed) return;
            this.changingPassword = true;
            try {
                const response = await axios.post('/api/auth/password', {
                    current_password: this.password.current,
                    new_password: this.password.new
                });
                this.passwordMessage = response.data.message;
                this.password = { current: '', new: '', repeat: '' };
                await this.loadSessions();
            } catch (error) {
                this.passwordFailed = true;
                this.passwordMessage = error.response?.data?.detail || 'Failed to change the password';
            } finally {
                this.changingPassword = false;
            }
        }
    },

    mounted() {
        this.loadUsername();
        this.loadPasskeys();
        this.loadSessions();
    }
};

window.AccountTab = AccountTab;

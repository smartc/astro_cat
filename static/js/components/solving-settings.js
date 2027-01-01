/**
 * Settings of the astrometry server, on the Configuration page.
 */

const SolvingSettings = {
    data: () => ({ status: null, enabled: false, url: '', key: '', saving: false, message: '', error: '' }),

    computed: {
        // The saved key is only kept for the address it was entered for
        keepsKey() { return this.status?.has_key && this.url.trim().replace(/\/+$/, '') === this.status.url; },

        progress() {
            const { state, solved, waiting, failed } = this.status;
            const states = { off: 'Off', idle: 'Up to date', solving: 'Solving', problem: 'Waiting to try again' };
            const text = state === 'waiting for an upload' ? 'Waiting for an upload to quarantine to finish' : states[state];
            return `${text}. ${solved} solved, ${waiting} waiting${failed ? `, ${failed} could not be solved` : ''}.`;
        },
    },

    template: `
        <form class="bg-white rounded-lg shadow p-6" @submit.prevent="save">
            <h2 class="text-xl font-bold mb-1">Plate Solving</h2>
            <p class="text-sm text-gray-600 mb-4">Optional. An astrometry server works out exactly where your frames point, so AstroCat can label the objects in them. One frame of each target in each imaging session is sent as a small copy, without its header. Any server that works like nova.astrometry.net will do, including one of your own.</p>
            <label class="flex items-center gap-3 mb-4 font-semibold"><input v-model="enabled" type="checkbox" class="w-5 h-5">Solve new imaging sessions</label>
            <div class="grid md:grid-cols-2 gap-4">
                <label class="block text-sm font-medium text-gray-700">Server address
                    <input v-model="url" type="url" :required="enabled" maxlength="300" placeholder="https://nova.astrometry.net" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
                <label class="block text-sm font-medium text-gray-700">API key
                    <input v-model="key" type="password" autocomplete="off" maxlength="300" :placeholder="keepsKey ? 'Saved. Leave empty to keep it' : 'If the server needs one'" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                </label>
            </div>
            <div class="flex flex-wrap items-center gap-3 mt-4">
                <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Checking…' : 'Save' }}</button>
                <button v-if="status?.failed" type="button" class="dash-button" @click="retry">Try the failed ones again</button>
                <span class="text-sm" aria-live="polite"><span v-if="error" class="text-red-800">{{ error }}</span><span v-else class="text-gray-600">{{ message }}</span></span>
            </div>
            <p v-if="status" class="text-sm text-gray-600 mt-4">{{ progress }}<span v-if="status.problem" class="block text-red-800">{{ status.problem }}</span></p>
        </form>
    `,

    watch: { '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.status) this.load(true); } } },

    methods: {
        async load(fill) {
            try {
                this.status = (await ApiService.solving.get()).data;
                if (fill) Object.assign(this, { enabled: this.status.enabled, url: this.status.url, key: '' });
            } catch (e) {
                console.error('Error loading the solving settings:', e);
            }
        },

        async save() {
            Object.assign(this, { saving: true, message: '', error: '' });
            try {
                await ApiService.solving.save({ enabled: this.enabled, url: this.url, api_key: this.key || null });
                await this.load(true);
                this.message = this.enabled ? 'Saved. The server answered.' : 'Saved.';
            } catch (e) {
                const detail = e.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The settings could not be saved.';
            } finally {
                this.saving = false;
            }
        },

        async retry() {
            await ApiService.solving.retry();
            await this.load();
        },
    },

    mounted() {
        this.timer = setInterval(() => {
            if (this.$root.activeTab === 'configuration' && !document.hidden) this.load();
        }, 5000);
    },

    beforeUnmount() { clearInterval(this.timer); },
};

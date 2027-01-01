/**
 * The computers with Target Scheduler, on the Configuration page.
 */

const SchedulerSettings = {
    components: { 'profile-defaults': ProfileDefaults },
    data: () => ({ computers: null, profiles: [], horizons: [], on: false, minutes: null, values: null, removing: null, saving: false, error: '' }),

    watch: { '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.values) this.load(); } } },

    methods: {
        async load() {
            this.error = '';
            try {
                Object.assign(this, (await ApiService.projects.getComputers()).data);
            } catch (e) {
                this.error = 'The computers could not be loaded.';
            }
            this.loadProfiles();
        },
        // Takes longer, as the seasons are calculated too
        async loadProfiles() {
            try {
                this.profiles = this.on ? (await ApiService.projects.get()).data.computers : [];
            } catch (e) {
                this.error = 'The profiles could not be loaded.';
            }
        },
        edit(computer) {
            this.values = computer ? { ...computer } : { name: '', address: '', horizon_id: null, offset_low: 5, offset_high: 10 };
            this.removing = null;
            this.error = '';
            this.$nextTick(() => [this.$refs.name].flat()[0]?.focus());
        },
        horizon(id) { return this.horizons.find(h => h.id === id)?.name; },
        about(c) { return [c.address, this.horizon(c.horizon_id) || 'No horizon chosen', `normal offset ${c.offset_low}° to ${c.offset_high}°`].join(' · '); },
        async run(action) {
            this.saving = true;
            this.error = '';
            try {
                this.computers = (await action()).data.computers;
                this.values = this.removing = null;
            } catch (e) {
                const detail = e.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : detail?.some(d => d.loc?.includes('address')) ? 'The address can only be a name or an IP address, without http:// or a port.' : 'This could not be saved. Check the values.';
            } finally {
                this.saving = false;
            }
        },
        save() { const { id, ...values } = this.values; this.run(() => ApiService.projects.saveComputer(values, id)); },
        async setWatch(event) {
            if (event.target.reportValidity()) await this.change({ minutes: Number(event.target.value) });
        },
        async turn(event) {
            const box = event.target;
            await this.change({ on: box.checked });
            box.checked = this.on;
            window.dispatchEvent(new CustomEvent(PROJECTS_ON, { detail: this.on }));
            this.loadProfiles();
        },
        async change(values) {
            this.error = '';
            try {
                Object.assign(this, (await ApiService.projects.changeSettings(values)).data);
            } catch (e) {
                this.error = 'This could not be saved.';
            }
        },
        // A second click removes it
        remove(c) {
            if (this.removing === c.id) this.run(() => ApiService.projects.removeComputer(c.id));
            else this.removing = c.id;
        },
    },

    template: `
        <section class="scheduler bg-white rounded-lg shadow p-6" aria-label="Target Scheduler">
            <h2 class="text-xl font-bold mb-1">Target Scheduler</h2>
            <label v-if="computers" class="flex items-center gap-2 my-3"><input :checked="on" type="checkbox" @change="turn">Show the projects of Target Scheduler in N.I.N.A. on a Projects page</label>
            <template v-if="on">
            <p class="text-sm text-gray-600 mb-4">The computers that run N.I.N.A. with Target Scheduler, for the Projects page. Turn on Target Scheduler's API in the preferences of the profile that you use, with port 8188. N.I.N.A.'s horizon comes from the Advanced API plugin, if it's there. AstroCat only reads.</p>
            <ul v-if="computers" class="text-sm">
                <li v-for="c in computers" :key="c.id" class="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 border-b border-gray-100">
                    <span class="mr-auto"><strong>{{ c.name }}</strong> <span class="text-gray-600">{{ about(c) }}</span></span>
                    <button type="button" class="link" :aria-label="'Edit ' + c.name" @click="edit(c)">Edit</button>
                    <button type="button" class="link text-red-700" :aria-label="'Remove ' + c.name" :disabled="saving" @click="remove(c)">{{ removing === c.id ? 'Remove it?' : 'Remove' }}</button>
                </li>
            </ul>
            <form v-if="values" class="mt-4" @submit.prevent="save">
                <div class="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
                    <label class="block text-sm font-medium text-gray-700">Name
                        <input ref="name" v-model="values.name" type="text" maxlength="50" required autocomplete="off" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                    </label>
                    <label class="block text-sm font-medium text-gray-700">Network name or IP address
                        <input v-model="values.address" type="text" maxlength="253" required autocomplete="off" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                    </label>
                    <label class="block text-sm font-medium text-gray-700">Its horizon here
                        <select v-model="values.horizon_id" class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal"><option :value="null">None</option><option v-for="h in horizons" :key="h.id" :value="h.id">{{ h.name }}</option></select>
                        <span class="block mt-1 text-xs font-normal text-gray-600">To warn if N.I.N.A.'s is different</span>
                    </label>
                    <label class="block text-sm font-medium text-gray-700">Lowest normal offset (°)
                        <input v-model.number="values.offset_low" type="number" min="0" max="45" step="0.5" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                    </label>
                    <label class="block text-sm font-medium text-gray-700">Highest normal offset (°)
                        <input v-model.number="values.offset_high" type="number" min="0" max="45" step="0.5" required class="w-full mt-1 px-3 py-2 border border-gray-300 rounded font-normal">
                    </label>
                </div>
                <div class="flex flex-wrap items-center gap-3 mt-4">
                    <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save' }}</button>
                    <button type="button" class="dash-button" @click="values = null; error = ''">Cancel</button>
                </div>
            </form>
            <button v-else-if="computers" type="button" class="link text-sm mt-3" @click="edit(null)">Add a computer</button>
            <label v-if="computers?.length" class="flex flex-wrap items-center gap-2 mt-4 text-sm">Read them every
                <input :value="minutes" type="number" min="0" max="240" step="1" required class="w-20 px-3 py-2 border border-gray-300 rounded" @change="setWatch">
                minutes, if they're on. 0 stops this.</label>
            <profile-defaults :computers="profiles"></profile-defaults>
            </template>
            <p v-if="error" role="alert" class="mt-3 text-sm text-red-700">{{ error }}</p>
        </section>
    `,
};

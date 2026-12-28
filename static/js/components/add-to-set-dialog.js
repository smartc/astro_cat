/**
 * Add the light frames of imaging sessions to a processing set
 * You choose the targets of each session, the filters, and a new or existing set
 */

const AddToSetDialog = {
    components: { 'dash-switch': DashSwitch },

    template: `
        <div v-if="show" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="add-title" @submit.prevent="add">
                <h3 id="add-title" class="text-lg font-bold px-5 py-4 border-b">Add to a processing set</h3>

                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <p v-if="!sessions" class="text-gray-600">Looking up the light frames…</p>
                    <p v-else-if="!sessions.length" class="text-gray-600">These imaging sessions have no usable light frames.</p>
                    <template v-else>
                        <fieldset>
                            <legend class="font-semibold mb-1">Light frames</legend>
                            <div v-for="session in sessions" :key="session.session_id" class="py-2 border-b border-gray-100">
                                <p class="text-gray-600">{{ dashDate(session.date) }} · {{ [session.telescope, session.camera].filter(Boolean).join(' · ') }}</p>
                                <label v-for="target in session.targets" :key="target.object" class="add-choice">
                                    <input v-model="target.ticked" type="checkbox">
                                    <span class="flex-1"><strong>{{ target.name }}</strong> · {{ target.filters.map(f => f.name).join(', ') }}</span>
                                    <span class="whitespace-nowrap">{{ amount(target.filters) }}</span>
                                </label>
                            </div>
                        </fieldset>

                        <fieldset v-if="filterNames.length > 1" class="mt-4">
                            <legend class="font-semibold">Filters</legend>
                            <div class="flex flex-wrap gap-x-5">
                                <label v-for="name in filterNames" :key="name" class="add-choice"><input v-model="filters" type="checkbox" :value="name">{{ name }}</label>
                            </div>
                        </fieldset>

                        <div class="mt-4">
                            <dash-switch v-model="mode" :options="[['new', 'New set'], ['existing', 'Existing set']]" label="Which set"></dash-switch>
                            <label v-if="mode === 'new'" class="block mt-3">
                                Name
                                <input v-model="name" type="text" placeholder="e.g., NGC7000 LRGB" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1" @input="named = true">
                            </label>
                            <label v-else class="block mt-3">
                                Processing set
                                <select v-model="setId" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                                    <option value="">Choose a set…</option>
                                    <option v-for="set in sets" :key="set.id" :value="set.id">{{ set.name }} ({{ set.lights }} lights, {{ set.id.slice(0, 4) }}-{{ set.id.slice(4, 6) }}-{{ set.id.slice(6, 8) }})</option>
                                </select>
                            </label>
                        </div>
                        <p class="mt-3 text-gray-600">Only light frames are added. Use Find Calibration in the set for the rest.</p>
                    </template>
                    <p v-if="error" role="alert" class="mt-3 text-red-700">{{ error }}</p>
                </div>

                <div class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <span v-if="sessions?.length" class="mr-auto text-gray-600" aria-live="polite">{{ amount(chosen) }}<template v-if="already">, {{ already.toLocaleString() }} of them already in the set</template></span>
                    <button type="button" data-dialog-close class="dash-button" :disabled="adding" @click="close">Cancel</button>
                    <button type="submit" class="dash-button primary" :disabled="!ready">{{ adding ? 'Adding…' : mode === 'new' ? 'Create set' : 'Add to set' }}</button>
                </div>
            </form>
        </div>
    `,

    data() {
        return { dashDate, show: false, sessions: null, filters: [], mode: 'new', name: '', named: false, sets: [], setId: '', inSet: null,
                 adding: false, error: '', request: 0 };
    },

    computed: {
        filterNames() { return [...new Set(this.sessions.flatMap(s => s.targets.flatMap(t => t.filters.map(f => f.name))))]; },
        chosenTargets() { return (this.sessions || []).flatMap(s => s.targets.filter(t => t.ticked)); },
        chosen() { return this.chosenTargets.flatMap(t => t.filters.filter(f => this.filters.includes(f.name))); },
        fileIds() { return this.chosen.flatMap(f => f.file_ids); },
        newIds() { return this.mode === 'existing' && this.inSet ? this.fileIds.filter(id => !this.inSet.has(id)) : this.fileIds; },
        already() { return this.fileIds.length - this.newIds.length; },
        ready() {
            return !this.adding && this.newIds.length > 0 && (this.mode === 'new' ? !!this.name.trim() : !!this.setId && !!this.inSet);
        },
        suggestedName() {
            const names = [...new Set(this.chosenTargets.map(t => t.name))];
            return names.length <= 3 ? names.join(' + ') : '';
        },
    },

    watch: {
        suggestedName(name) { if (!this.named) this.name = name; },

        // Files that are already in the set are left out
        async setId(id) {
            this.inSet = null;
            this.error = '';
            if (!id) return;
            try {
                const { data } = await ApiService.processingSessions.getFiles(id);
                if (id === this.setId) this.inSet = new Set(data.map(f => f.id));
            } catch (error) {
                this.fail('Failed to check the set', error);
            }
        },
    },

    methods: {
        /** picks: { imaging session ID: names of the targets to tick }; filters: the ones to tick, or none for all; added: called afterwards */
        async open(picks, filters = [], added = null) {
            const request = ++this.request;
            this.added = added;
            Object.assign(this, { show: true, sessions: null, mode: 'new', name: '', named: false, sets: [], setId: '', inSet: null, adding: false, error: '' });
            try {
                const [lights, sets] = await Promise.all([
                    ApiService.imagingSessions.getLights(Object.keys(picks)), ApiService.processingSessions.getAll({ page: 1, limit: 100 })]);
                if (request !== this.request) return;
                const sessions = lights.data.sessions;
                for (const s of sessions) for (const t of s.targets) t.ticked = picks[s.session_id].includes(t.object);
                this.sets = sets.data.sessions;
                this.sessions = sessions;
                const some = this.filterNames.filter(name => filters.includes(name));
                this.filters = some.length ? some : this.filterNames;
            } catch (error) {
                if (request === this.request) this.fail('Failed to look up the light frames', error);
            }
        },

        amount(parts) {
            const lights = parts.reduce((sum, f) => sum + f.file_ids.length, 0);
            return dashLights(lights, parts.reduce((sum, f) => sum + f.seconds, 0));
        },

        async add() {
            if (!this.ready) return;
            this.adding = true;
            this.error = '';
            let id = this.setId;
            try {
                if (this.mode === 'new') {
                    const { data } = await ApiService.processingSessions.create({ name: this.name.trim(), file_ids: this.newIds, notes: null });
                    id = data.session_id;
                } else {
                    await ApiService.processingSessions.addFiles(id, this.newIds);
                }
            } catch (error) {
                this.fail('Failed to add the light frames', error);
                return;
            } finally {
                this.adding = false;
            }
            this.close();
            this.added?.();
            this.$root.loadProcessingSessions();
            this.$root.loadImagingSessions();
            this.$root.$refs.processingDetailsModal.viewProcessingSession(id);
            await window.refreshStats();
        },

        fail(what, error) { this.error = `${what}: ${error.response?.data?.detail || error.message}`; },

        close() {
            this.request++;  // ignore replies that are still on their way
            this.show = false;
        },
    },
};

window.AddToSetDialog = AddToSetDialog;

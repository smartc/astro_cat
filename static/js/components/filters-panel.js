/**
 * The filters and the names they have in FITS headers, on the Equipment page.
 */

const FiltersPanel = {
    data: () => ({ filters: [], unknown: [], loading: true, error: '', message: '', editing: null, saving: false, formError: '', move: { to: '', until: '' } }),

    template: `
        <div class="bg-white rounded-lg shadow p-6">
            <div class="flex flex-wrap justify-between items-center gap-3 mb-1">
                <h2 class="text-xl font-bold">Filters</h2>
                <button type="button" class="dash-button primary" @click="edit()">Add a filter</button>
            </div>
            <p class="text-sm text-gray-600 mb-4">AstroCat knows a filter by the name your capture program writes in the header, so give each of your filters a name of its own there. Pages, notes and new folders use the plain name, which filters can share. Capital letters make no difference. Changes apply to the next import.</p>
            <p v-if="error" role="alert" class="mb-4 text-red-800">{{ error }}</p>
            <p aria-live="polite" class="text-sm text-gray-600" :class="{ 'mb-4': message }">{{ message }}</p>

            <section v-if="unknown.length" class="filter-unknown">
                <h3 class="font-bold">Names without a filter</h3>
                <div v-for="u in unknown" :key="u.name" class="flex flex-wrap items-center gap-3 mt-3">
                    <span class="flex-1" style="min-width: 180px;"><strong>{{ u.name }}</strong> <span class="text-gray-600">{{ u.files.toLocaleString() }} {{ u.files === 1 ? 'frame' : 'frames' }}, {{ u.cameras.join(', ') }}</span></span>
                    <select :aria-label="'Filter for ' + u.name" class="border border-gray-300 rounded px-3 py-2 text-sm" :disabled="saving" @change="choose(u, $event)">
                        <option value="">Which filter is this?</option>
                        <option value="new">A new filter</option>
                        <option v-for="f in filters" :key="f.id" :value="f.id">{{ f.label }}</option>
                    </select>
                </div>
            </section>

            <p v-if="loading" class="text-gray-600">Loading…</p>
            <ul v-else class="filter-list">
                <li v-for="f in filters" :key="f.id">
                    <div class="filter-name"><strong>{{ f.name }}</strong><span class="block text-sm text-gray-600">{{ f.product || 'Brand and model not entered' }}</span></div>
                    <div class="filter-headers text-sm"><span class="text-gray-600">In headers: </span>{{ f.names.join(', ') || 'none' }}</div>
                    <div class="filter-uses text-sm text-gray-600">{{ f.lights ? f.lights.toLocaleString() + ' lights, ' + f.cameras.join(', ') : 'No lights' }}</div>
                    <div class="filter-astrobin text-sm">
                        <span v-if="f.astrobin_id">AstroBin {{ f.astrobin_id }}</span>
                        <span v-else class="text-gray-600">No AstroBin ID</span>
                    </div>
                    <button type="button" class="dash-button small" :aria-label="'Edit ' + f.label" @click="edit(f)">Edit</button>
                </li>
            </ul>

            <div v-if="editing" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
                <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="filter-title" @submit.prevent="save">
                    <h3 id="filter-title" class="text-lg font-bold px-5 py-4 border-b">{{ editing.id ? 'Edit ' + editing.label : 'Add a filter' }}</h3>
                    <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                        <label class="block font-medium">Name to show
                            <input v-model="editing.name" type="text" required maxlength="50" placeholder="L, or Ha-3nm" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                        </label>
                        <label class="block font-medium">Brand, model and size
                            <input v-model="editing.product" type="text" maxlength="120" placeholder="Antlia Luminance 1.25&quot;" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                        </label>
                        <label class="block font-medium">Names in FITS headers, one on each line
                            <textarea v-model="editing.names" rows="3" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"></textarea>
                            <span v-if="taken.length" class="block mt-1 font-normal text-red-800">{{ taken.join('. ') }}. Saving moves the name and its frames to this filter.</span>
                        </label>
                        <label class="block font-medium">AstroBin ID
                            <input v-model="editing.astrobin" type="text" maxlength="300" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                            <span class="block mt-1 font-normal text-gray-600">The number, or the address of the filter's page on AstroBin.</span>
                        </label>
                        <fieldset v-if="editing.files" class="border-t pt-4" aria-label="Older frames">
                            <p class="font-medium">Older frames were taken with another filter</p>
                            <p class="text-gray-600 mt-1">For a header name that you used for two filters, one after the other.</p>
                            <div class="flex flex-wrap items-end gap-3 mt-2">
                                <label>Up to and including<input v-model="move.until" type="date" class="block border border-gray-300 rounded px-3 py-2 mt-1"></label>
                                <label class="flex-1" style="min-width: 150px;">Filter
                                    <select v-model="move.to" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                                        <option value="">Choose</option>
                                        <option v-for="f in filters.filter(f => f.id !== editing.id)" :key="f.id" :value="f.id">{{ f.label }}</option>
                                    </select>
                                </label>
                                <button type="button" class="dash-button" :disabled="saving || !move.to || !move.until" @click="moveOlder">Move frames</button>
                            </div>
                        </fieldset>
                        <p v-if="formError" role="alert" class="text-red-800">{{ formError }}</p>
                    </div>
                    <div class="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                        <button v-if="editing.id && !editing.files" type="button" class="dash-button danger" style="margin-right: auto;" :disabled="saving" @click="remove">Delete</button>
                        <button type="button" data-dialog-close class="dash-button" :disabled="saving" @click="editing = null">Cancel</button>
                        <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save' }}</button>
                    </div>
                </form>
            </div>
        </div>
    `,

    computed: {
        // Names in the form that belong to another filter now
        taken() {
            const typed = this.lines().map(n => n.toLowerCase());
            return this.filters.filter(f => f.id !== this.editing.id).flatMap(f =>
                f.names.filter(n => typed.includes(n.toLowerCase())).map(n => `${n} belongs to ${f.label}`));
        },
    },

    methods: {
        lines() { return this.editing.names.split('\n').map(n => n.trim()).filter(Boolean); },

        async load() {
            try {
                const { data } = await ApiService.filters.getAll();
                Object.assign(this, { filters: data.filters, unknown: data.unknown, error: '' });
            } catch (e) {
                console.error('Error loading the filters:', e);
                this.error = 'The filters could not be loaded.';
            } finally {
                this.loading = false;
            }
        },

        edit(f, name = '') {
            this.formError = '';
            this.move = { to: '', until: '' };
            this.editing = f
                ? { id: f.id, label: f.label, files: f.files, name: f.name, product: f.product || '', names: f.names.join('\n'), astrobin: f.astrobin_id ? String(f.astrobin_id) : '' }
                : { id: null, files: 0, name: '', product: '', names: name, astrobin: '' };
        },

        // Runs a change, and says how many frames it changed
        async change(request, showError) {
            this.saving = true;
            this.message = '';
            showError('');
            try {
                const count = (await request()).data.files_changed;
                this.message = count ? `Saved. ${count.toLocaleString()} ${count === 1 ? 'frame' : 'frames'} changed.` : 'Saved.';
                this.editing = null;
                await this.load();
            } catch (e) {
                const detail = e.response?.data?.detail;
                showError(typeof detail === 'string' ? detail : 'The change could not be saved.');
            } finally {
                this.saving = false;
            }
        },

        save() {
            const { id, name, product, astrobin } = this.editing;
            const values = { name, product, astrobin, names: this.lines() };
            return this.change(() => id ? ApiService.filters.save(id, values) : ApiService.filters.add(values), e => { this.formError = e; });
        },

        moveOlder() {
            return this.change(() => ApiService.filters.move(this.editing.id, { to: this.move.to, until: this.move.until }), e => { this.formError = e; });
        },

        remove() {
            return this.change(() => ApiService.filters.remove(this.editing.id), e => { this.formError = e; });
        },

        choose(unknown, event) {
            const chosen = event.target.value;
            event.target.value = '';
            if (chosen === 'new') this.edit(null, unknown.name);
            else if (chosen) this.change(() => ApiService.filters.addName(chosen, unknown.name), e => { this.error = e; });
        },
    },

    mounted() { this.load(); },
};

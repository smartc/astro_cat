/**
 * The filters and the names they have in FITS headers, on the Equipment page.
 */

const FiltersPanel = {
    components: { AstrobinLink, EquipmentFormButtons, EquipmentStats, EquipmentTable },
    data: () => ({ filters: [], unknown: [], loading: true, error: '', message: '', editing: null, saving: false, formError: '' }),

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
            <equipment-table v-else kind="filter" title="Filter" :rows="rows" :columns="columns" @edit="edit"></equipment-table>

            <div v-if="editing" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
                <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="filter-title" @submit.prevent="save">
                    <h3 id="filter-title" class="text-lg font-bold px-5 py-4 border-b">{{ editing.id ? 'Edit ' + editing.label : 'Add a filter' }}</h3>
                    <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                        <equipment-stats v-if="editing.stats" :stats="editing.stats"></equipment-stats>
                        <label class="block font-medium">Name to show
                            <input v-model="editing.name" type="text" required maxlength="50" placeholder="L, or Ha-3nm" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                        </label>
                        <label class="block font-medium">Manufacturer
                            <input v-model="editing.brand" type="text" maxlength="50" placeholder="Antlia" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                        </label>
                        <label class="block font-medium">Model and size
                            <input v-model="editing.product" type="text" maxlength="120" placeholder="Luminance 1.25&quot;" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal">
                        </label>
                        <label class="block font-medium">Details
                            <textarea v-model="editing.details" rows="2" maxlength="1000" placeholder="Passband, coatings, thickness" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"></textarea>
                        </label>
                        <label class="block font-medium">Names in FITS headers, one on each line
                            <textarea v-model="editing.names" rows="3" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal"></textarea>
                            <span v-if="taken.length" class="block mt-1 font-normal text-red-800">{{ taken.join('. ') }}. Saving moves the name and its frames to this filter.</span>
                        </label>
                        <div>
                            <div class="flex items-center gap-2"><label for="filter-astrobin" class="font-medium">AstroBin ID</label><astrobin-link v-if="typedId" :kind="'filter'" :id="typedId"></astrobin-link></div>
                            <input id="filter-astrobin" v-model="editing.astrobin" type="text" maxlength="300" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-normal" aria-describedby="filter-astrobin-hint">
                            <span id="filter-astrobin-hint" class="block mt-1 text-gray-600">The number, or the address of the filter's page on AstroBin.</span>
                        </div>
                        <p v-if="formError" role="alert" class="text-red-800">{{ formError }}</p>
                    </div>
                    <equipment-form-buttons :name="editing.label" :saved="!!editing.id" :files="editing.stats?.files" :saving="saving" @cancel="editing = null" @remove="remove"></equipment-form-buttons>
                </form>
            </div>
        </div>
    `,

    computed: {
        columns: () => [
            { key: 'maker', label: 'Manufacturer' },
            { key: 'headers', label: 'FITS header names' },
            ...EQUIPMENT_USE.columns,
            { key: 'used', label: 'Used with' },
        ],
        rows() {
            return this.filters.map(f => ({ ...f, ...EQUIPMENT_USE.row(f), key: f.id, maker: f.brand, about: [f.model || 'Model not entered', f.details].filter(Boolean), headers: f.names.join(', '), used: f.cameras.join(', '), item: f }));
        },

        typedId() { return AstroBin.number('filter', this.editing.astrobin); },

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
            this.editing = f
                ? { id: f.id, label: f.label, stats: f.stats, name: f.name, brand: f.brand, product: f.model, details: f.details || '', names: f.names.join('\n'), astrobin: f.astrobin_id ? String(f.astrobin_id) : '' }
                : { id: null, name: '', brand: '', product: '', details: '', names: name, astrobin: '' };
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
            const { id, name, brand, product, details, astrobin } = this.editing;
            const values = { name, brand, product, details, astrobin, names: this.lines() };
            return this.change(() => id ? ApiService.filters.save(id, values) : ApiService.filters.add(values), e => { this.formError = e; });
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

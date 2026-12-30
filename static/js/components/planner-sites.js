/**
 * Where the planner looks from: choosing a location, and changing them on the Configuration page.
 */

const PlannerSites = {
    props: { sites: Array, site: Object, editable: Boolean },
    emits: ['choose', 'saved'],

    // Editing is the location that the form is about. A new one has no id
    data: () => ({ editing: null, deleting: false, busy: false, error: '' }),

    watch: {
        site() { this.close(); },
        sites: { immediate: true, handler(sites) { if (this.editable && !sites.length) this.start(); } },
    },

    computed: {
        // Its horizons go with it
        question() {
            const { name, horizons } = this.sites.find(s => s.id === this.editing.id) || {};
            return `Delete ${name}${horizons?.length ? ` and its ${horizons.length === 1 ? 'horizon' : horizons.length + ' horizons'}` : ''}?`;
        },
    },

    methods: {
        start(site = {}) {
            this.editing = { id: null, name: '', latitude: null, longitude: null, is_default: !this.sites.length, forecast: false, chart: '', ...site };
            this.deleting = false;
            this.error = '';
        },
        close() { if (this.sites.length) this.editing = null; },

        async send(request) {
            if (this.busy) return;
            this.busy = true;
            this.error = '';
            try {
                const { data } = await request();
                this.editing = null;
                this.$emit('saved', data);
            } catch (error) {
                const detail = error.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The location could not be saved';
            } finally {
                this.busy = false;
            }
        },
        save() {
            const { id, name, latitude, longitude, is_default, forecast, chart } = this.editing;
            this.send(() => ApiService.planner.saveSite({ name, latitude, longitude, is_default, forecast, chart }, id));
        },
        // A second click deletes it
        remove() {
            if (this.deleting) this.send(() => ApiService.planner.removeSite(this.editing.id));
            this.deleting = !this.deleting;
        },
    },

    template: `
        <div v-if="site" class="planner-site">
            <label>Location<select :value="site.id" @change="$emit('choose', sites.find(s => s.id === Number($event.target.value)))">
                <option v-for="s in sites" :key="s.id" :value="s.id">{{ s.name }}{{ s.is_default && sites.length > 1 ? ' (default)' : '' }}</option>
            </select></label>
            <button v-if="editable" type="button" class="dash-button small" :aria-expanded="!!editing?.id" @click="editing?.id ? close() : start(site)">Edit</button>
            <button v-if="editable" type="button" class="dash-button small" :aria-expanded="!!editing && !editing.id" @click="editing && !editing.id ? close() : start()">Add</button>
        </div>
        <form v-if="editing" class="planner-site-form" :aria-label="editing.id ? 'Change this location' : 'New location'" @submit.prevent="save" @keydown.esc="close">
            <p v-if="!sites.length" class="w-full text-gray-700">The planner needs to know where you image from. None of your light frames has it in the header, so please add it here.</p>
            <label>Name<input v-model="editing.name" type="text" maxlength="50" required autocomplete="off"></label>
            <label title="North is positive">Latitude<span><input v-model.number="editing.latitude" type="number" min="-90" max="90" step="any" required>°</span></label>
            <label title="East is positive, west is negative">Longitude<span><input v-model.number="editing.longitude" type="number" min="-180" max="180" step="any" required>°</span></label>
            <label v-if="sites.length && !site?.is_default || sites.length && !editing.id" class="check"><input v-model="editing.is_default" type="checkbox">My default</label>
            <label class="check"><input v-model="editing.forecast" type="checkbox">Show the Clear Sky Chart</label>
            <label v-if="editing.forecast" title="Name or address of another chart. Without one, it is the chart at this position">Another chart<input v-model="editing.chart" type="text" maxlength="200" autocomplete="off" :placeholder="editing.chart_here || 'The one here'"></label>
            <button type="submit" class="dash-button" :disabled="busy">Save</button>
            <button v-if="sites.length" type="button" class="dash-button" @click="close">Cancel</button>
            <button v-if="editing.id && sites.length > 1" type="button" class="dash-button" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? question : 'Delete' }}</button>
            <p class="w-full text-sm text-gray-600">Latitudes south of the equator and longitudes west of Greenwich are negative.</p>
            <p v-if="editing.forecast" class="w-full text-sm text-gray-600">Clear Sky Charts are forecasts for North America by <a href="https://darkdragonsastro.com" target="_blank" rel="noopener" class="underline">Dark Dragons Astronomy</a>. AstroCat gets the chart from them while you use the Overview or the Planner.</p>
            <p v-if="error" class="w-full text-red-700" role="alert">{{ error }}</p>
        </form>
    `,
};

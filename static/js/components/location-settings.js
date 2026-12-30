/**
 * The locations of the planner and what blocks the view there, on the Configuration page.
 */

// How high it reaches in each direction, all the way around
const HorizonPicture = {
    mixins: [plannerWidth],
    props: { points: Array, offset: Number },

    data: () => ({ PLANNER, height: 130, left: 34, right: 10, top: 8, bottom: 22 }),

    computed: {
        most() { return Math.max(60, ...this.points.map(p => p[1] + (this.offset || 0))); },
        // Level beyond the first and last point, which is close enough for a picture
        all() { return [[0, this.points[0][1]], ...this.points, [360, this.points[this.points.length - 1][1]]]; },
        ground() { return `M${this.x(0)} ${this.y(0)}L${this.line(0)}L${this.x(360)} ${this.y(0)}Z`; },
        needed() { return `M${this.line(this.offset)}`; },
    },

    methods: {
        line(above) { return this.all.map(([azimuth, altitude]) => `${this.x(azimuth)} ${this.y(Math.max(0, altitude + above))}`).join('L'); },
        x(azimuth) { return +(this.left + azimuth / 360 * (this.width - this.left - this.right)).toFixed(1); },
        y(altitude) { return +(this.top + (1 - altitude / this.most) * (this.height - this.top - this.bottom)).toFixed(1); },
    },

    template: `
        <div class="planner-chart w-full" :style="{ height: height + 'px' }" role="img" aria-label="Altitude of the horizon in each direction, from north through east, south and west">
            <svg v-if="width" :width="width" :height="height">
                <path :d="ground" :fill="PLANNER.ground" :stroke="PLANNER.limit" stroke-linejoin="round"/>
                <path v-if="offset" :d="needed" fill="none" :stroke="PLANNER.limit" stroke-width="1.5" stroke-dasharray="6 4"/>
                <g v-for="tick in [0, 30, 60]" :key="tick">
                    <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? PLANNER.grid : PLANNER.dark"/>
                    <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}°</text>
                </g>
                <text v-for="(name, i) in ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']" :key="i" :x="x(i * 45)" :y="height - 5" text-anchor="middle">{{ name }}</text>
            </svg>
        </div>
    `,
};

// What both forms do. A second click on Delete deletes
const placeForm = {
    emits: ['saved', 'close'],
    data: () => ({ values: null, deleting: false, busy: false, error: '' }),

    methods: {
        async send(request) {
            if (this.busy) return;
            this.busy = true;
            this.error = '';
            try {
                this.$emit('saved', (await request()).data);
            } catch (error) {
                const detail = error.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'This could not be saved';
            } finally {
                this.busy = false;
            }
        },
    },
};

// Without a site, it is for a new one
const SiteForm = {
    mixins: [placeForm],
    props: { site: Object, sites: Array },

    created() {
        this.values = { name: '', latitude: null, longitude: null, is_default: !this.sites.length, forecast: false, chart: '', ...this.site };
    },

    computed: {
        // Its horizons go with it
        question() {
            const { name, horizons } = this.site;
            return `Delete ${name}${horizons.length ? ` and its ${horizons.length === 1 ? 'horizon' : horizons.length + ' horizons'}` : ''}?`;
        },
    },

    methods: {
        save() {
            const { name, latitude, longitude, is_default, forecast, chart } = this.values;
            this.send(() => ApiService.planner.saveSite({ name, latitude, longitude, is_default, forecast, chart }, this.site?.id));
        },
        remove() {
            if (this.deleting) this.send(() => ApiService.planner.removeSite(this.site.id));
            this.deleting = !this.deleting;
        },
    },

    template: `
        <form class="planner-site-form" :aria-label="site ? 'Change ' + site.name : 'New location'" @submit.prevent="save" @keydown.esc="$emit('close')">
            <label>Name<input v-model="values.name" type="text" maxlength="50" required autocomplete="off"></label>
            <label title="North is positive">Latitude<span><input v-model.number="values.latitude" type="number" min="-90" max="90" step="any" required>°</span></label>
            <label title="East is positive, west is negative">Longitude<span><input v-model.number="values.longitude" type="number" min="-180" max="180" step="any" required>°</span></label>
            <label v-if="sites.length && !site?.is_default" class="check"><input v-model="values.is_default" type="checkbox">My default</label>
            <label class="check"><input v-model="values.forecast" type="checkbox">Show the Clear Sky Chart</label>
            <label v-if="values.forecast" title="Name or address of the chart. When it's empty, the one at this position is used">Clear Sky Chart<input v-model="values.chart" type="text" maxlength="200" autocomplete="off" :placeholder="values.chart_here || 'The one here'"></label>
            <button type="submit" class="dash-button" :disabled="busy">Save</button>
            <button v-if="sites.length" type="button" class="dash-button" @click="$emit('close')">Cancel</button>
            <button v-if="site && sites.length > 1" type="button" class="dash-button" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? question : 'Delete' }}</button>
            <p class="w-full text-sm text-gray-600">Latitudes south of the equator and longitudes west of Greenwich are negative.</p>
            <p v-if="values.forecast" class="w-full text-sm text-gray-600">Clear Sky Charts are forecasts for North America by <a href="https://darkdragonsastro.com" target="_blank" rel="noopener" class="underline">Dark Dragons Astronomy</a>. AstroCat gets the chart from them while you use the Overview or the Planner.</p>
            <p v-if="error" class="w-full text-red-700" role="alert">{{ error }}</p>
        </form>
    `,
};

// Without a horizon, it is for a new one
const HorizonForm = {
    mixins: [placeForm],
    components: { 'horizon-picture': HorizonPicture },
    props: { site: Object, horizon: Object },

    data: () => ({ upload: null }),

    // It stays open after a new file, to look at its picture
    watch: { horizon: { immediate: true, handler() { this.values = { name: '', offset: 0, with_lowest: false, ...this.horizon }; this.upload = null; } } },

    methods: {
        async read(event) {
            const [file] = event.target.files;
            this.upload = null;
            this.error = '';
            if (!file) return;
            if (file.size > 200_000) {
                this.error = 'This file is too large for a horizon file';
                return;
            }
            const text = await file.text();
            this.upload = { file: file.name, text };
            // A name to start with
            this.values.name ||= file.name.replace(/\.[^.]*$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 50);
        },

        save() {
            const { name, offset, with_lowest } = this.values;
            this.send(async () => {
                const { data } = await ApiService.planner.saveHorizon(this.site.id, { name, offset, with_lowest, ...this.upload }, this.horizon?.id);
                return { data: { ...data, look: !!this.upload } };
            });
        },
        remove() {
            if (this.deleting) this.send(() => ApiService.planner.removeHorizon(this.site.id, this.horizon.id));
            this.deleting = !this.deleting;
        },
    },

    template: `
        <form class="planner-site-form" :aria-label="horizon ? 'Change ' + horizon.name : 'New horizon for ' + site.name" @submit.prevent="save" @keydown.esc="$emit('close')">
            <label>{{ horizon ? 'New file, to replace it' : 'Horizon file' }}<input :key="values.file" type="file" accept=".hrz,.txt,.csv" :required="!horizon" @change="read"></label>
            <label>Name<input v-model="values.name" type="text" maxlength="50" required autocomplete="off" placeholder="East pier"></label>
            <label title="A target must be at least this far above the horizon">Offset above it<span><input v-model.number="values.offset" type="number" min="0" max="45" step="any" required>°</span></label>
            <label class="check"><input v-model="values.with_lowest" type="checkbox">Also use the lowest altitude</label>
            <button type="submit" class="dash-button" :disabled="busy">Save</button>
            <button type="button" class="dash-button" @click="$emit('close')">{{ horizon ? 'Close' : 'Cancel' }}</button>
            <button v-if="horizon" type="button" class="dash-button" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? 'Delete ' + horizon.name + '?' : 'Delete' }}</button>
            <p v-if="error" class="w-full text-red-700" role="alert">{{ error }}</p>
            <template v-if="horizon">
                <p class="w-full text-sm text-gray-600">{{ horizon.points.length }} points{{ horizon.file ? ' from ' + horizon.file : '' }}{{ values.offset > 0 ? '. The dashed line is ' + values.offset + '° above it' : '' }}</p>
                <horizon-picture :points="horizon.points" :offset="Number(values.offset) || 0"></horizon-picture>
            </template>
            <p v-else class="w-full text-sm text-gray-600">Use a custom horizon file of N.I.N.A., with an azimuth and an altitude in degrees on each line. North is 0 and east is 90.</p>
        </form>
    `,
};

const LocationSettings = {
    components: { 'site-form': SiteForm, 'horizon-form': HorizonForm },

    // Open is the form that is shown: 'site 3', 'horizon 5', or 'add' for a new location and 'add 3' for a new horizon there
    data: () => ({ sites: null, open: '', error: '' }),

    watch: {
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && !this.sites) this.load(); } },
    },

    methods: {
        async load() {
            this.error = '';
            try {
                this.sites = (await ApiService.planner.get()).data.sites;
            } catch (e) {
                this.error = 'The locations could not be loaded.';
            }
        },

        toggle(form) { this.open = this.open === form ? '' : form; },

        // The answer has the location and the horizon that were just saved, if there are any
        useSites({ sites, chosen, horizon, look }) {
            const known = this.sites.some(s => s.horizons.some(h => h.id === horizon));
            this.sites = sites;
            this.open = look ? `horizon ${horizon}` : '';
            // The planner starts with a new one
            if (horizon && !known) localStorage.setItem(PLANNER_HORIZONS, JSON.stringify({ ...JSON.parse(localStorage.getItem(PLANNER_HORIZONS) || '{}'), [chosen]: horizon }));
        },

        where({ latitude, longitude, forecast }) {
            return `${Math.abs(latitude)}° ${latitude < 0 ? 'S' : 'N'}, ${Math.abs(longitude)}° ${longitude < 0 ? 'W' : 'E'}${forecast ? ' · Clear Sky Chart' : ''}`;
        },

        about({ offset, with_lowest }) {
            return [offset > 0 && `${offset}° above it`, with_lowest && 'with the lowest altitude'].filter(Boolean).join(', ');
        },
    },

    template: `
        <section class="planner bg-white rounded-lg shadow p-6" aria-label="Locations">
            <h2 class="text-xl font-bold mb-1">Locations and Horizons</h2>
            <p class="text-sm text-gray-600 mb-4">Where you image from, for the Planner and Sky Tonight. Each location can have several horizons, for example one for each pier.</p>
            <p v-if="error" class="text-red-700" role="alert">{{ error }}</p>
            <template v-if="sites">
                <p v-if="!sites.length" class="text-gray-700 mb-3">None of your light frames has a location in the header, so please add one here.</p>
                <ul class="place-list">
                    <li v-for="s in sites" :key="s.id">
                        <div class="place">
                            <strong>{{ s.name }}</strong><small>{{ where(s) }}{{ s.is_default && sites.length > 1 ? ' · default' : '' }}</small>
                            <button type="button" class="dash-button small" :aria-label="'Edit ' + s.name" :aria-expanded="open === 'site ' + s.id" @click="toggle('site ' + s.id)">Edit</button>
                        </div>
                        <site-form v-if="open === 'site ' + s.id" :site="s" :sites="sites" @saved="useSites" @close="open = ''"></site-form>
                        <ul>
                            <li v-for="h in s.horizons" :key="h.id">
                                <div class="place">
                                    <span>{{ h.name }}</span><small v-if="about(h)">{{ about(h) }}</small>
                                    <button type="button" class="dash-button small" :aria-label="'Edit ' + h.name" :aria-expanded="open === 'horizon ' + h.id" @click="toggle('horizon ' + h.id)">Edit</button>
                                </div>
                                <horizon-form v-if="open === 'horizon ' + h.id" :site="s" :horizon="h" @saved="useSites" @close="open = ''"></horizon-form>
                            </li>
                            <li>
                                <div class="place"><button type="button" class="dash-button small" :aria-expanded="open === 'add ' + s.id" @click="toggle('add ' + s.id)">Add a horizon</button></div>
                                <horizon-form v-if="open === 'add ' + s.id" :site="s" @saved="useSites" @close="open = ''"></horizon-form>
                            </li>
                        </ul>
                    </li>
                </ul>
                <button v-if="sites.length" type="button" class="dash-button small mt-3" :aria-expanded="open === 'add'" @click="toggle('add')">Add a location</button>
                <site-form v-if="open === 'add' || !sites.length" class="mt-3" :sites="sites" @saved="useSites" @close="open = ''"></site-form>
            </template>
        </section>
    `,
};

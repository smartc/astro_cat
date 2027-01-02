/**
 * The locations of the planner and what blocks the view there, on the Configuration page.
 */

// The points of a horizon in text, by azimuth. The same rules as in horizons.py, but a first line with headings is fine
function readHorizon(text) {
    const points = [];
    text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/).forEach((raw, i) => {
        const line = raw.split('#')[0].trim();
        if (!line || (!points.length && !/\d/.test(line))) return;
        const values = line.split(/[\s,;]+/).filter(Boolean).map(Number);
        if (values.length !== 2 || values.some(v => !Number.isFinite(v))) throw new Error(`Line ${i + 1} isn't an azimuth and an altitude: ${line.slice(0, 40)}`);
        const [azimuth, altitude] = values;
        if (azimuth < 0 || azimuth > 360 || altitude < -90 || altitude > 90) throw new Error(`Line ${i + 1} has an azimuth outside 0 to 360 or an altitude outside -90 to 90: ${line.slice(0, 40)}`);
        points.push(values);
    });
    if (points.length && points[0][0] > points[points.length - 1][0]) points.reverse();
    return points.sort((a, b) => a[0] - b[0]);  // keeps the order of a vertical edge
}

const horizonText = (points) => points.map(p => p.join(', ')).join('\n');

// N.I.N.A. keeps only the last of two points at the same azimuth, and a wall would become a slope.
// So one side of a vertical edge is moved by a hundredth of a degree
function withoutEdges(points) {
    const at = new Map();
    points.forEach(([azimuth, altitude]) => at.set(azimuth, [...(at.get(azimuth) || []), altitude]));
    return [...at].flatMap(([azimuth, altitudes]) => {
        const first = altitudes[0], last = altitudes[altitudes.length - 1];
        if (first === last) return [[azimuth, last]];
        const near = Math.round((azimuth + (azimuth ? -0.01 : 0.01)) * 100) / 100;
        return azimuth ? [[near, first], [azimuth, last]] : [[azimuth, first], [near, last]];
    });
}

// As in the files of N.I.N.A.
function downloadHorizon(name, points) {
    const url = URL.createObjectURL(new Blob([`# ${name.trim()}\n# Azimuth\tAltitude\n`, withoutEdges(points).map(p => p.join('\t') + '\n').join('')], { type: 'text/plain' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `${name.trim().replace(/[^\p{L}\p{N}-]+/gu, '_') || 'Horizon'}.hrz` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const samePoints = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The points with the line past north, which goes from the last one to the first one
function wholeHorizon(points) {
    const first = points[0], last = points[points.length - 1];
    if (!first) return [];
    const gap = first[0] + 360 - last[0], north = gap ? last[1] + (first[1] - last[1]) * (360 - last[0]) / gap : first[1];
    return [...(first[0] > 0 ? [[0, north]] : []), ...points, ...(last[0] < 360 ? [[360, north]] : [])];
}

// Its shape in small, to open the form with
const HorizonProfile = {
    props: { points: Array },
    data: () => ({ PLANNER }),
    computed: {
        ground() { return `M0 60L${wholeHorizon(this.points).map(([azimuth, altitude]) => `${azimuth} ${60 - Math.min(60, Math.max(0, altitude))}`).join('L')}L360 60Z`; },
    },
    template: `
        <button type="button" class="horizon-profile" title="North, east, south, west and north again, up to 60°">
            <svg viewBox="0 0 360 60" preserveAspectRatio="none" aria-hidden="true"><path :d="ground" :fill="PLANNER.ground" :stroke="PLANNER.limit" vector-effect="non-scaling-stroke"/></svg>
        </button>
    `,
};

// How high it reaches in each direction, all the way around. A click adds a point, and points can be dragged
const HorizonChart = {
    mixins: [plannerWidth],
    props: { points: Array, offset: Number, selected: Number },
    emits: ['before', 'change', 'select'],

    data: () => ({ PLANNER, height: 250, left: 34, right: 12, top: 10, bottom: 22, dragging: false, pointer: null }),

    computed: {
        all() { return wholeHorizon(this.points); },
        ground() { return this.all.length ? `M${this.x(0)} ${this.y(0)}L${this.line(0)}L${this.x(360)} ${this.y(0)}Z` : ''; },
    },

    methods: {
        line(above) { return this.all.map(([azimuth, altitude]) => `${this.x(azimuth)} ${this.y(altitude + above)}`).join('L'); },
        x(azimuth) { return +(this.left + azimuth / 360 * (this.width - this.left - this.right)).toFixed(1); },
        y(altitude) { return +(this.top + (1 - Math.min(90, Math.max(0, altitude)) / 90) * (this.height - this.top - this.bottom)).toFixed(1); },

        // Whole degrees
        at(event) {
            const box = this.$refs.svg.getBoundingClientRect(), within = (v, most) => Math.round(Math.min(most, Math.max(0, v)));
            return [within((event.clientX - box.left - this.left) / (this.width - this.left - this.right) * 360, 360),
                    within((1 - (event.clientY - box.top - this.top) / (this.height - this.top - this.bottom)) * 90, 90)];
        },

        add(event) {
            if (event.target.closest('.point')) return;
            const point = this.at(event), after = this.points.findIndex(p => p[0] > point[0]), i = after < 0 ? this.points.length : after;
            this.$emit('before');
            this.$emit('change', this.points.toSpliced(i, 0, point));
            this.$emit('select', i);
        },

        grab(event, i) {
            event.target.setPointerCapture(event.pointerId);
            this.dragging = true;
            this.$emit('before');
            this.$emit('select', i);
        },
        drag(event) {
            this.pointer = this.at(event);
            if (this.dragging && this.selected !== null) this.move(this.selected, this.pointer);
        },
        // Between its neighbors, and right above one of them for a wall
        move(i, [azimuth, altitude]) {
            const from = this.points[i - 1]?.[0] ?? 0, to = this.points[i + 1]?.[0] ?? 360;
            const point = [Math.min(to, Math.max(from, azimuth)), Math.min(90, Math.max(0, altitude))];
            if (!samePoints(point, this.points[i])) this.$emit('change', this.points.with(i, point));
        },

        onKey(event) {
            const i = this.selected, step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
            if (i === null || !this.points[i]) return;
            if (step) {
                if (!event.repeat) this.$emit('before');
                this.move(i, [this.points[i][0] + step[0], this.points[i][1] + step[1]]);
            } else if (event.key === 'Delete' || event.key === 'Backspace') {
                this.$emit('before');
                this.$emit('change', this.points.toSpliced(i, 1));
                this.$emit('select', null);
            } else return;
            event.preventDefault();
        },
    },

    template: `
        <div class="planner-chart horizon-chart" :style="{ height: height + 'px' }" tabindex="0" role="group" @keydown="onKey"
             aria-label="Altitude of the horizon in each direction, from north through east, south and west. The arrow keys move the chosen point and Delete removes it. The list of points can be edited too.">
            <svg v-if="width" ref="svg" :width="width" :height="height" @click="add" @pointermove="drag" @pointerleave="pointer = null">
                <rect :width="width" :height="height" fill="transparent"/>
                <path :d="ground" :fill="PLANNER.ground" :stroke="PLANNER.limit" stroke-linejoin="round"/>
                <path v-if="offset && all.length" :d="'M' + line(offset)" fill="none" :stroke="PLANNER.limit" stroke-width="1.5" stroke-dasharray="6 4"/>
                <g v-for="tick in [0, 30, 60, 90]" :key="tick">
                    <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? PLANNER.grid : PLANNER.dark"/>
                    <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}°</text>
                </g>
                <text v-for="(name, i) in ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']" :key="name + i" :x="x(i * 45)" :y="height - 5" text-anchor="middle">{{ name }}</text>
                <text v-if="!points.length" :x="(left + width - right) / 2" :y="height / 2" text-anchor="middle">Click to add points</text>
                <g v-for="(point, i) in points" :key="i" class="point" :class="{ chosen: i === selected }" @pointerdown="grab($event, i)" @pointerup="dragging = false" @pointercancel="dragging = false">
                    <circle :cx="x(point[0])" :cy="y(point[1])" r="11" fill="transparent"/>
                    <circle :cx="x(point[0])" :cy="y(point[1])" :r="i === selected ? 6 : 4" class="dot"/>
                </g>
                <text v-if="pointer" :x="width - right" :y="top + 12" text-anchor="end">{{ pointer[0] }}°, {{ pointer[1] }}° high</text>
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

// The fields of a location. Without a site, it is for a new one
const SiteForm = {
    mixins: [placeForm],
    props: { site: Object, sites: Array },

    computed: {
        stored() {
            const { name = '', latitude = null, longitude = null, is_default = !this.sites.length, forecast = false, chart = '' } = this.site || {};
            return JSON.stringify({ name, latitude, longitude, is_default, forecast, chart });
        },
        changed() { return JSON.stringify(this.values) !== this.stored; },
        // Its horizons go with it
        question() {
            const { name, horizons } = this.site;
            return `Delete ${name}${horizons.length ? ` and its ${horizons.length === 1 ? 'horizon' : horizons.length + ' horizons'}` : ''}?`;
        },
    },

    // Saving something else leaves what was typed here
    watch: { stored: { immediate: true, handler() { this.reset(); } } },

    methods: {
        reset() {
            this.values = JSON.parse(this.stored);
            this.error = '';
        },
        save() { this.send(() => ApiService.planner.saveSite(this.values, this.site?.id)); },
        remove() {
            if (this.deleting) this.send(() => ApiService.planner.removeSite(this.site.id));
            this.deleting = !this.deleting;
        },
    },

    template: `
        <form class="place-fields" :aria-label="site ? site.name : 'New location'" @submit.prevent="save" @keydown.esc="site ? reset() : $emit('close')">
            <label class="name">Name<input v-model="values.name" type="text" maxlength="50" required autocomplete="off"></label>
            <label title="North is positive, south is negative">Latitude<span><input v-model.number="values.latitude" type="number" min="-90" max="90" step="any" required>°</span></label>
            <label title="East is positive, west is negative">Longitude<span><input v-model.number="values.longitude" type="number" min="-180" max="180" step="any" required>°</span></label>
            <label title="Name or address of the chart. When it's empty, the one at this position is used">Clear Sky Chart<span>
                <input v-model="values.forecast" type="checkbox" aria-label="Show the Clear Sky Chart">
                <input v-model="values.chart" type="text" maxlength="200" autocomplete="off" :disabled="!values.forecast" :placeholder="site?.chart_here || 'The one here'"></span></label>
            <label v-if="sites.length > 1 || sites.length && !site">Default<span class="only"><input v-model="values.is_default" type="checkbox" :disabled="site?.is_default" :title="site?.is_default ? 'To change it, choose another one' : null"></span></label>
            <span class="actions">
                <button type="submit" class="dash-button small primary" :disabled="busy || site && !changed">Save</button>
                <button v-if="site && changed" type="button" class="link" @click="reset">Undo</button>
                <button v-if="!site && sites.length" type="button" class="link" @click="$emit('close')">Cancel</button>
                <button v-if="site && sites.length > 1" type="button" class="link" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? question : 'Delete' }}</button>
            </span>
            <p v-if="error" class="w-full text-red-700" role="alert">{{ error }}</p>
        </form>
    `,
};

// Without a horizon, it is for a new one
const HorizonForm = {
    mixins: [placeForm],
    components: { 'horizon-chart': HorizonChart },
    props: { site: Object, horizon: Object },

    // The points and the text are the same, except while the text has a mistake. The file is the one the points were read from
    data: () => ({ points: [], text: '', mistake: '', selected: null, file: null, history: [] }),

    created() {
        const { name = '', offset = 0, with_lowest = false, points = [] } = this.horizon || {};
        this.values = { name, offset, with_lowest };
        this.show(points);
    },

    computed: {
        chosen() { return this.points[this.selected] || null; },
        undoable() { return this.history.some(points => !samePoints(points, this.points)); },
    },

    methods: {
        show(points) {
            this.points = points;
            this.text = horizonText(points);
            this.mistake = '';
        },
        remember() { this.history.push(this.points); },
        undo() {
            while (this.history.length) {
                const points = this.history.pop();
                if (samePoints(points, this.points)) continue;
                this.selected = null;
                this.show(points);
                return;
            }
        },
        type() {
            this.selected = null;
            try {
                this.points = readHorizon(this.text);
                this.mistake = '';
            } catch (error) {
                this.mistake = error.message;
            }
        },
        removePoint() {
            this.remember();
            this.show(this.points.toSpliced(this.selected, 1));
            this.selected = null;
        },

        async read(event) {
            const [file] = event.target.files;
            if (!file) return;
            this.error = '';
            if (file.size > 200_000) {
                this.error = 'This file is too large for a horizon file';
                return;
            }
            const text = await file.text();
            event.target.value = '';  // the same file can be chosen again
            this.remember();
            this.text = text;
            this.type();
            if (this.mistake) return;
            this.show(this.points);
            this.file = { name: file.name, points: this.points };
            // A name to start with
            this.values.name ||= file.name.replace(/\.[^.]*$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 50);
        },

        save() {
            if (this.mistake) return;
            if (this.points.length < 2) {
                this.error = 'A horizon needs at least two points';
                return;
            }
            const file = this.file && samePoints(this.file.points, this.points) ? this.file.name : null;
            // The name of the file stays when only the rest was changed
            const points = !file && samePoints(this.points, this.horizon?.points) ? {} : { file, text: horizonText(this.points) };
            this.send(() => ApiService.planner.saveHorizon(this.site.id, { ...this.values, ...points }, this.horizon?.id));
        },
        download() { downloadHorizon(this.values.name, this.points); },
        remove() {
            if (this.deleting) this.send(() => ApiService.planner.removeHorizon(this.site.id, this.horizon.id));
            this.deleting = !this.deleting;
        },
    },

    template: `
        <form class="horizon-form" :aria-label="horizon ? 'Change ' + horizon.name : 'New horizon for ' + site.name" @submit.prevent="save">
            <div class="place-fields">
                <label class="name">Name<input v-model="values.name" type="text" maxlength="50" required autocomplete="off" placeholder="East pier"></label>
                <label title="A target must be at least this far above the horizon">Offset above it<span><input v-model.number="values.offset" type="number" min="0" max="45" step="any" required>°</span></label>
                <label>Also use the lowest altitude<span class="only"><input v-model="values.with_lowest" type="checkbox"></span></label>
            </div>
            <div class="horizon-parts">
                <div class="min-w-0">
                    <horizon-chart :points="points" :offset="Number(values.offset) || 0" :selected="selected" @before="remember" @change="show" @select="selected = $event"></horizon-chart>
                    <p class="horizon-point">
                        <template v-if="chosen">Point at {{ chosen[0] }}°, {{ chosen[1] }}° high <button type="button" class="link" @click="removePoint">Remove it</button></template>
                        <template v-else>Click to add a point, and drag a point to move it.</template>
                        <button v-if="undoable" type="button" class="link" @click="undo">Undo</button>
                    </p>
                </div>
                <label>Azimuth, altitude<textarea v-model="text" rows="10" spellcheck="false" placeholder="0, 10&#10;90, 25&#10;180, 15" @focus="remember" @input="type"></textarea></label>
            </div>
            <p v-if="mistake || error" class="text-red-700 mb-2" role="alert">{{ mistake || error }}</p>
            <p class="actions">
                <button type="submit" class="dash-button small primary" :disabled="busy || !!mistake">Save</button>
                <button type="button" class="link" @click="$emit('close')">Cancel</button>
                <label class="link">Read a file<input type="file" class="sr-only" accept=".hrz,.txt,.csv" @change="read"></label>
                <button v-if="points.length > 1 && !mistake" type="button" class="link" @click="download">Export</button>
                <button v-if="horizon" type="button" class="link" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? 'Delete ' + horizon.name + '?' : 'Delete' }}</button>
            </p>
            <p class="text-sm text-gray-600 mt-2">You can also paste the points, or read a custom horizon file of N.I.N.A. Each line has an azimuth and an altitude in degrees. North is 0 and east is 90.</p>
        </form>
    `,
};

const LocationSettings = {
    components: { 'site-form': SiteForm, 'horizon-form': HorizonForm, 'horizon-profile': HorizonProfile },

    // Open is the form that is shown: 'horizon 5', 'add 3' for a new horizon at a location, or 'add' for a new location
    data: () => ({ sites: null, open: '', error: '', FORECAST_CREDITS }),

    watch: {
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'configuration' && (!this.sites || !this.open)) this.load(); } },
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

        downloadHorizon,

        toggle(form) { this.open = this.open === form ? '' : form; },

        // The answer has the location and the horizon that were just saved, if there are any
        useSites({ sites, chosen, horizon }) {
            const known = this.sites.some(s => s.horizons.some(h => h.id === horizon));
            this.sites = sites;
            this.open = '';
            // The planner starts with a new one
            if (horizon && !known) localStorage.setItem(PLANNER_HORIZONS, JSON.stringify({ ...JSON.parse(localStorage.getItem(PLANNER_HORIZONS) || '{}'), [chosen]: horizon }));
        },

        about({ points, file, offset, with_lowest }) {
            return [`${points.length} points${file ? ' from ' + file : ''}`, offset > 0 && `${offset}° above it`, with_lowest && 'with the lowest altitude'].filter(Boolean).join(' · ');
        },
    },

    template: `
        <section class="planner places-card bg-white rounded-lg shadow p-6" aria-label="Locations">
            <h2 class="text-xl font-bold mb-1">Locations and Horizons</h2>
            <p class="text-sm text-gray-600 mb-4">Where you image from, for the Planner and Sky Tonight. Each location can have several horizons, for example one for each pier.</p>
            <p v-if="error" class="text-red-700" role="alert">{{ error }}</p>
            <template v-if="sites">
                <p v-if="!sites.length" class="text-gray-700 mb-3">None of your light frames has a location in the header, so please add one here.</p>
                <div v-for="s in sites" :key="s.id" class="place">
                    <site-form :site="s" :sites="sites" @saved="useSites"></site-form>
                    <ul :aria-label="'Horizons of ' + s.name">
                        <li v-for="h in s.horizons" :key="h.id">
                            <div class="horizon-row">
                            <strong>{{ h.name }}</strong>
                            <horizon-profile :points="h.points" :aria-label="'Open ' + h.name" @click="toggle('horizon ' + h.id)"></horizon-profile>
                            <small>{{ about(h) }}</small>
                            <button type="button" class="link" :aria-label="'Edit ' + h.name" :aria-expanded="open === 'horizon ' + h.id" @click="toggle('horizon ' + h.id)">Edit</button>
                            <button type="button" class="link" :aria-label="'Export ' + h.name" title="Download a horizon file for N.I.N.A." @click="downloadHorizon(h.name, h.points)">Export</button>
                            </div>
                            <horizon-form v-if="open === 'horizon ' + h.id" :site="s" :horizon="h" @saved="useSites" @close="open = ''"></horizon-form>
                        </li>
                        <li>
                            <button type="button" class="link" :aria-expanded="open === 'add ' + s.id" @click="toggle('add ' + s.id)">Add a horizon</button>
                            <horizon-form v-if="open === 'add ' + s.id" :site="s" @saved="useSites" @close="open = ''"></horizon-form>
                        </li>
                    </ul>
                </div>
                <site-form v-if="open === 'add' || !sites.length" class="place" :sites="sites" @saved="useSites" @close="open = ''"></site-form>
                <button v-else type="button" class="link" @click="toggle('add')">Add a location</button>
                <p class="text-sm text-gray-600 mt-4">Clear Sky Charts are forecasts for North America by <a href="https://darkdragonsastro.com" target="_blank" rel="noopener" class="underline">Dark Dragons Astronomy</a>, created by Attilla Danko. Forecasts by Allan Rahill and the Canadian Meteorological Centre, ECMWF and NOAA. <a :href="FORECAST_CREDITS" target="_blank" rel="noopener" class="underline">Full credits</a>. AstroCat only looks at the chart while you use the Overview or the Planner.</p>
            </template>
        </section>
    `,
};

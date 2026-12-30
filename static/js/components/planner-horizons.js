/**
 * What blocks the view: choosing a horizon of the location, and uploading them from files on the Configuration page.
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

const PlannerHorizons = {
    components: { 'horizon-picture': HorizonPicture },
    props: { site: Object, horizon: Object, editable: Boolean },
    emits: ['choose', 'saved'],

    // Editing is the horizon that the form is about. A new one has no id
    data: () => ({ editing: null, upload: null, deleting: false, busy: false, error: '' }),

    watch: {
        'site.id'() { this.close(); },
        'horizon.id'() { this.close(); },
    },

    methods: {
        start(horizon = {}) {
            this.editing = { id: null, name: '', offset: 0, with_lowest: false, ...horizon };
            this.upload = null;
            this.deleting = false;
            this.error = '';
        },
        close() { this.editing = null; },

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
            this.editing.name ||= file.name.replace(/\.[^.]*$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 50);
        },

        async send(request) {
            if (this.busy) return;
            this.busy = true;
            this.error = '';
            try {
                const { data } = await request();
                this.$emit('saved', data);
                return data;
            } catch (error) {
                const detail = error.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The horizon could not be saved';
            } finally {
                this.busy = false;
            }
        },
        async save() {
            const { upload, editing: { id, name, offset, with_lowest } } = this;
            const saved = await this.send(() => ApiService.planner.saveHorizon(this.site.id, { name, offset, with_lowest, ...upload }, id));
            if (!saved) return;
            await this.$nextTick();
            // A new file stays open, to look at its picture
            if (upload) this.start(this.horizon);
            else this.close();
        },
        // A second click deletes it
        async remove() {
            if (this.deleting && await this.send(() => ApiService.planner.removeHorizon(this.site.id, this.editing.id))) this.close();
            this.deleting = !this.deleting;
        },
    },

    template: `
        <div class="planner-site">
            <label>Horizon<select :value="horizon?.id || ''" @change="$emit('choose', Number($event.target.value) || null)">
                <option v-if="!editable || !site.horizons.length" value="">{{ editable ? 'None yet' : 'Fixed altitude' }}</option>
                <option v-for="h in site.horizons" :key="h.id" :value="h.id">{{ h.name }}</option>
            </select></label>
            <button v-if="editable && horizon" type="button" class="dash-button small" aria-label="Edit this horizon" :aria-expanded="!!editing?.id" @click="editing?.id ? close() : start(horizon)">Edit</button>
            <button v-if="editable" type="button" class="dash-button small" aria-label="Add a horizon" :aria-expanded="!!editing && !editing.id" @click="editing && !editing.id ? close() : start()">Add</button>
        </div>
        <form v-if="editing" class="planner-site-form" :aria-label="editing.id ? 'Change this horizon' : 'New horizon'" @submit.prevent="save" @keydown.esc="close">
            <label>{{ editing.id ? 'New file, to replace it' : 'Horizon file' }}<input :key="editing.id + ' ' + editing.file" type="file" accept=".hrz,.txt,.csv" :required="!editing.id" @change="read"></label>
            <label>Name<input v-model="editing.name" type="text" maxlength="50" required autocomplete="off" placeholder="East pier"></label>
            <label title="A target must be at least this far above the horizon">Offset above it<span><input v-model.number="editing.offset" type="number" min="0" max="45" step="any" required>°</span></label>
            <label class="check"><input v-model="editing.with_lowest" type="checkbox">Also use the lowest altitude</label>
            <button type="submit" class="dash-button" :disabled="busy">Save</button>
            <button type="button" class="dash-button" @click="close">{{ editing.id ? 'Close' : 'Cancel' }}</button>
            <button v-if="editing.id" type="button" class="dash-button" :disabled="busy" @click="remove" @blur="deleting = false">{{ deleting ? 'Delete ' + horizon?.name + '?' : 'Delete' }}</button>
            <p v-if="error" class="w-full text-red-700" role="alert">{{ error }}</p>
            <template v-if="editing.points">
                <p class="w-full text-sm text-gray-600">{{ editing.points.length }} points{{ editing.file ? ' from ' + editing.file : '' }}{{ editing.offset > 0 ? '. The dashed line is ' + editing.offset + '° above it' : '' }}</p>
                <horizon-picture :points="editing.points" :offset="Number(editing.offset) || 0"></horizon-picture>
            </template>
            <p v-else class="w-full text-sm text-gray-600">For {{ site.name }}. Use a custom horizon file of N.I.N.A., with an azimuth and an altitude in degrees on each line. North is 0 and east is 90.</p>
        </form>
    `,
};

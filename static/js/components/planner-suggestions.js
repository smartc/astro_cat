/**
 * Targets to try: what fits the camera and telescope, is up, and hasn't been imaged yet.
 */

const PLANNER_KINDS = [['galaxies', 'Galaxies'], ['nebulae', 'Nebulae'], ['clusters', 'Clusters'], ['dark', 'Dark nebulae']];
const PLANNER_LEVELS = { 1: 'Bright', 2: 'Medium brightness', 3: 'Faint' };
const PLANNER_CONTRAST = { 1: 'High contrast', 2: 'Medium contrast', 3: 'Low contrast' };

const PlannerSuggestions = {
    props: { gear: Object, limits: Object, start: String },
    emits: ['pick', 'error'],

    data() {
        return {
            PLANNER_KINDS, plannerDay,
            camera: this.gear.camera || this.gear.cameras[0], telescope: this.gear.telescope || this.gear.telescopes[0],
            when: 'next', kinds: ['galaxies', 'nebulae'], faintest: 3, shot: false,
            found: null, shown: 12, loading: false,
        };
    },

    computed: {
        // The next 30 nights, or one of the months of the year that the planner covers
        times() {
            const all = [{ value: 'next', text: 'Next 30 nights', first: 0, nights: 30 }];
            const start = new Date(`${this.start}T00:00:00Z`);
            for (let m = 1; m <= 11; m++) {
                const from = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + m, 1), to = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + m + 1, 1);
                const date = new Date(from).toISOString().slice(0, 10);
                all.push({ value: date, text: plannerDay(date, { month: 'long', year: 'numeric' }), first: Math.round((from - start) / 864e5), nights: Math.round((to - from) / 864e5) });
            }
            return all;
        },
        time() { return this.times.find(t => t.value === this.when) || this.times[0]; },
        wish() {
            if (!this.limits || !this.camera || !this.telescope || !this.kinds.length) return null;
            return { ...this.limits, camera: this.camera, telescope: this.telescope, first: this.time.first, nights: this.time.nights,
                     kinds: this.kinds.join(','), faintest: this.faintest, shot: this.shot };
        },
        // A night in the middle of the time that was chosen
        night() {
            if (this.when === 'next') return this.start;
            const day = new Date(`${this.start}T00:00:00Z`);
            day.setUTCDate(day.getUTCDate() + this.time.first + 14);
            return day.toISOString().slice(0, 10);
        },
    },

    watch: {
        wish: { immediate: true, handler(wish, before) {
            if (JSON.stringify(wish) === JSON.stringify(before)) return;
            clearTimeout(this.timer);
            this.timer = setTimeout(this.load, before ? 300 : 0);
        } },
    },

    methods: {
        plannerHours,

        async load() {
            const wish = this.wish;
            if (!wish) { this.found = null; return; }
            this.loading = true;
            try {
                const found = (await ApiService.planner.getSuggestions(wish)).data;
                if (wish !== this.wish) return;
                this.found = found;
                this.shown = 12;
            } catch (error) {
                this.$emit('error', error);
            } finally {
                if (wish === this.wish) this.loading = false;
            }
        },

        toggle(kind) {
            this.kinds = this.kinds.includes(kind) ? this.kinds.filter(k => k !== kind) : [...this.kinds, kind];
        },

        // The frame as a picture, 100 wide, with the long side of the object along it
        shape(idea) {
            const { long, short } = this.found.frame;
            return { box: `0 0 100 ${short / long * 100}`, x: 50, y: short / long * 50, rx: idea.size / long * 50, ry: idea.width / long * 50 };
        },
        size({ size, width }) { return size === width ? `${Math.round(size)}′` : `${Math.round(size)}′ × ${Math.round(width)}′`; },
        brightness(idea) { return (idea.kind === 'dark nebula' ? PLANNER_CONTRAST : PLANNER_LEVELS)[idea.level] || 'Brightness unknown'; },
        until({ season }) {
            if (!season) return '';
            return season.all_year ? 'in season all year' : `in season until ${plannerDay(season.last)}`;
        },
        pick(idea) {
            // The hours so far are looked up by the target's own name
            const own = idea.shot && this.$root.targets.find(t => t.name === idea.shot);
            this.$emit('pick', { key: own?.key, name: idea.name, common: idea.common, kind: idea.kind, size: idea.size, mag: idea.mag, ra: idea.ra, dec: idea.dec }, this.night);
        },
    },

    beforeUnmount() { clearTimeout(this.timer); },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5" aria-label="Suggestions">
            <h3 class="text-lg font-bold text-gray-800">Suggestions</h3>
            <p class="text-sm text-gray-600">Targets that fit your gear and are up at the time you choose. Pick one to see its year.</p>
            <div class="planner-wish">
                <label>Telescope<select v-model="telescope"><option v-for="name in gear.telescopes" :key="name">{{ name }}</option></select></label>
                <label>Camera<select v-model="camera"><option v-for="name in gear.cameras" :key="name">{{ name }}</option></select></label>
                <label>When<select v-model="when"><option v-for="t in times" :key="t.value" :value="t.value">{{ t.text }}</option></select></label>
                <label>Brightness<select v-model="faintest"><option :value="3">Any</option><option :value="2">Not faint</option><option :value="1">Only bright</option></select></label>
                <div class="dash-switch" role="group" aria-label="Kinds of target">
                    <button v-for="[value, text] in PLANNER_KINDS" :key="value" type="button" :aria-pressed="kinds.includes(value)" @click="toggle(value)">{{ text }}</button>
                </div>
                <label class="check"><input v-model="shot" type="checkbox">Include what I've imaged</label>
            </div>

            <p v-if="!kinds.length" class="text-gray-600 py-6">Choose at least one kind of target.</p>
            <p v-else-if="!found" class="text-gray-600 py-6">{{ loading ? 'Looking for targets…' : '' }}</p>
            <template v-else>
                <p class="text-sm text-gray-600">Your frame is {{ Math.round(found.frame.long) }}′ × {{ Math.round(found.frame.short) }}′. Hours are for an average night above {{ limits?.altitude }}°, without looking at the moon.</p>
                <p v-if="!found.targets.length" class="py-6 text-gray-700">Nothing fits. Nights may be too short at that time, so try fewer hours needed, a lower altitude or less darkness, or choose more kinds.</p>
                <div class="planner-ideas">
                    <button v-for="idea in found.targets.slice(0, shown)" :key="idea.name" type="button" class="planner-idea" @click="pick(idea)">
                        <svg :viewBox="shape(idea).box" aria-hidden="true"><ellipse :cx="shape(idea).x" :cy="shape(idea).y" :rx="shape(idea).rx" :ry="shape(idea).ry" fill="#5aa5f5" fill-opacity="0.35" stroke="#9cc9fa"/></svg>
                        <span>
                            <strong>{{ idea.common || idea.name }}</strong>
                            <span>{{ [idea.common && idea.name, idea.kind, size(idea)].filter(Boolean).join(' · ') }}</span>
                            <span><b>{{ plannerHours(idea.hours) }} a night</b>, {{ until(idea) }}</span>
                            <span>{{ brightness(idea) }}</span>
                            <small v-if="idea.shot">Imaged: {{ idea.shot }}</small>
                            <small v-else-if="idea.background_of">Small in your frames of {{ idea.background_of }}</small>
                            <small v-if="idea.near.length">With {{ idea.near.slice(0, 3).join(', ') }}{{ idea.near.length > 3 ? ' and more' : '' }}</small>
                        </span>
                    </button>
                </div>
                <button v-if="found.targets.length > shown" type="button" class="dash-button mt-4" @click="shown += 12">Show more</button>
            </template>
        </section>
    `,
};

/**
 * Targets to try: what fits the camera and telescope, is up, and hasn't been imaged yet.
 */

const PLANNER_KINDS = [['galaxies', 'Galaxies'], ['nebulae', 'Nebulae'], ['clusters', 'Clusters'], ['dark', 'Dark nebulae']];
const PLANNER_LEVELS = { 1: 'Bright', 2: 'Medium brightness', 3: 'Faint' };
const PLANNER_CONTRAST = { 1: 'High contrast', 2: 'Medium contrast', 3: 'Low contrast' };

const PlannerSuggestions = {
    components: { 'facet-select': FacetSelect },
    props: { gear: Object, limits: Object, above: String, start: String, wishes: Array, list: Object, lists: Array, rig: Object },  // the lists are on another page
    emits: ['pick', 'wish', 'rig', 'open-list', 'error'],

    data() {
        return {
            PLANNER_KINDS, plannerDay, AstroBin,
            camera: this.gear.camera || this.gear.cameras[0], telescope: this.gear.telescope || this.gear.telescopes[0],
            when: 'next', kinds: ['galaxies', 'nebulae'], faintest: 3, shot: false, catalogs: [],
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
        chosen() { return { telescope: this.telescope, camera: this.camera }; },
        time() { return this.times.find(t => t.value === this.when) || this.times[0]; },
        wish() {
            if (!this.limits || !this.camera || !this.telescope || !this.kinds.length) return null;
            return { ...this.limits, camera: this.camera, telescope: this.telescope, first: this.time.first, nights: this.time.nights,
                     kinds: this.kinds.join(','), faintest: this.faintest, shot: this.shot, catalogs: this.catalogs.join(',') };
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
        chosen(chosen) { this.$emit('rig', chosen); },
        // The equipment of the wish list that was opened, or chosen for a frame
        rig({ telescope, camera }) {
            if (this.gear.telescopes.includes(telescope) && this.gear.cameras.includes(camera)) Object.assign(this, { telescope, camera });
        },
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

        // The frame with north up. The camera is turned if the object only fits that way
        framed(idea) {
            const { long, short } = this.found.frame, a = idea.size / 2, b = idea.width / 2;
            const turn = (idea.angle ?? 90) * Math.PI / 180;
            const across = 2 * Math.hypot(a * Math.sin(turn), b * Math.cos(turn)), up = 2 * Math.hypot(a * Math.cos(turn), b * Math.sin(turn));
            const lying = Math.max(across / long, up / short), standing = Math.max(across / short, up / long);
            return lying <= 1 || lying <= standing ? { width: long, height: short } : { width: short, height: long };
        },
        // On the picture, angles from north to east go to the left
        outline(idea) {
            const { width, height } = this.framed(idea);
            return { cx: width / 2, cy: height / 2, rx: idea.size / 2, ry: idea.width / 2, transform: `rotate(${90 - (idea.angle ?? 90)} ${width / 2} ${height / 2})` };
        },
        picture(idea) {
            const { width, height } = this.framed(idea);
            return plannerPicture(idea, width, height);
        },
        size({ size, width }) { return size === width ? `${Math.round(size)}′` : `${Math.round(size)}′ × ${Math.round(width)}′`; },
        brightness(idea) { return (idea.kind === 'dark nebula' ? PLANNER_CONTRAST : PLANNER_LEVELS)[idea.level] || 'Brightness unknown'; },
        until({ season }) {
            if (!season) return '';
            return season.all_year ? 'in season all year' : `in season until ${plannerDay(season.last)}`;
        },
        target(idea) {
            // The hours so far are looked up by the target's own name
            const own = idea.shot && this.$root.targets.find(t => t.name === idea.shot);
            return { key: own?.key, name: idea.name, common: idea.common, kind: idea.kind, size: idea.size, mag: idea.mag, ra: idea.ra, dec: idea.dec, frame: this.framed(idea), telescope: this.telescope, camera: this.camera };
        },
        pick(idea) { this.$emit('pick', this.target(idea), this.night); },
        wished(idea) { return this.wishes.some(w => w.target.name === idea.name && w.telescope === this.telescope && w.camera === this.camera); },
        // Framed in the middle. The rest can be changed on the wish list
        add(idea) {
            const target = this.target(idea), field = plannerField(this.gear, this.telescope, this.camera);
            this.$emit('wish', { name: TargetScheduler.name(target), target, ra: idea.ra, dec: idea.dec, rotation: target.frame.width < target.frame.height ? 90 : 0,
                                 list_id: this.list.id, telescope: this.telescope, camera: this.camera, width: field[0], height: field[1] });
        },
    },

    beforeUnmount() { clearTimeout(this.timer); },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5" aria-label="Suggestions">
            <h3 class="text-lg font-bold text-gray-800">Suggestions</h3>
            <p class="text-sm text-gray-600">Targets that fit your gear and are up at the time you choose. Pick one to see its year.</p>
            <div class="planner-wish">
                <label v-if="lists.length > 1">Wish list<select :value="list.id" @change="$emit('open-list', Number($event.target.value))"><option v-for="each in lists" :key="each.id" :value="each.id">{{ each.name }}</option></select></label>
                <label>Telescope<select v-model="telescope"><option v-for="name in gear.telescopes" :key="name">{{ name }}</option></select></label>
                <label>Camera<select v-model="camera"><option v-for="name in gear.cameras" :key="name">{{ name }}</option></select></label>
                <label>When<select v-model="when"><option v-for="t in times" :key="t.value" :value="t.value">{{ t.text }}</option></select></label>
                <label>Brightness<select v-model="faintest"><option :value="3">Any</option><option :value="2">Not faint</option><option :value="1">Only bright</option></select></label>
                <facet-select v-model="catalogs" class="planner-catalogs" label="Catalog" all-text="All catalogs" :options="found?.catalogs || []"></facet-select>
                <div class="dash-switch" role="group" aria-label="Kinds of target">
                    <button v-for="[value, text] in PLANNER_KINDS" :key="value" type="button" :aria-pressed="kinds.includes(value)" @click="toggle(value)">{{ text }}</button>
                </div>
                <label class="check"><input v-model="shot" type="checkbox">Include what I've imaged</label>
            </div>

            <p v-if="!kinds.length" class="text-gray-600 py-6">Choose at least one kind of target.</p>
            <p v-else-if="!found" class="text-gray-600 py-6">{{ loading ? 'Looking for targets…' : '' }}</p>
            <template v-else>
                <p class="text-sm text-gray-600">Your frame is {{ Math.round(found.frame.long) }}′ × {{ Math.round(found.frame.short) }}′. Hours are for an average night {{ above }}, without looking at the moon.</p>
                <p v-if="!found.targets.length" class="py-6 text-gray-700">Nothing fits. Nights may be too short at that time, so try fewer hours needed, a lower altitude or less darkness, or choose more kinds{{ catalogs.length ? ' or catalogs' : '' }}.</p>
                <div class="planner-ideas">
                    <div v-for="idea in found.targets.slice(0, shown)" :key="idea.name" class="planner-idea" @click="pick(idea)">
                        <div class="picture" :style="{ aspectRatio: framed(idea).width + ' / ' + framed(idea).height }">
                            <img :key="picture(idea)" :src="picture(idea)" alt="" loading="lazy" @error="$event.target.hidden = true">
                            <svg :viewBox="'0 0 ' + framed(idea).width + ' ' + framed(idea).height" aria-hidden="true"><ellipse v-bind="outline(idea)"/></svg>
                        </div>
                        <div>
                            <button type="button" @click.stop="pick(idea)">{{ idea.common || idea.name }}</button>
                            <span>{{ [idea.common && idea.name, idea.kind, size(idea)].filter(Boolean).join(' · ') }}</span>
                            <span><b>{{ plannerHours(idea.hours) }} a night</b>, {{ until(idea) }}</span>
                            <span>{{ brightness(idea) }}</span>
                            <small v-if="idea.shot">Imaged: {{ idea.shot }}</small>
                            <small v-else-if="idea.background_of">Small in your frames of {{ idea.background_of }}</small>
                            <small v-if="idea.near.length">With {{ idea.near.slice(0, 3).join(', ') }}{{ idea.near.length > 3 ? ' and more' : '' }}</small>
                            <a :href="AstroBin.search(idea.name)" target="_blank" rel="noopener" @click.stop>Search AstroBin</a>
                            <em v-if="wished(idea)">On {{ list.name }}</em>
                            <button v-else type="button" class="link" @click.stop="add(idea)">Add to {{ list.name }}</button>
                        </div>
                    </div>
                </div>
                <button v-if="found.targets.length > shown" type="button" class="dash-button mt-4" @click="shown += 12">Show more</button>
                <p class="text-sm text-gray-600 mt-4">Pictures: Digitized Sky Survey (DSS2), colored by the CDS, Strasbourg. They show your whole frame with north up, and the line is the size in the catalog.</p>
            </template>
        </section>
    `,
};

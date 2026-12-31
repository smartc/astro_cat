/**
 * On the page of a processing set: light frames that aren't in it, but point at the same place with the same camera angle
 */

const TIME_LIMITS = [[1, '1 day'], [7, '7 days'], [30, '30 days'], [60, '60 days'], [90, '90 days'], [365, '1 year']];

// Days from a date to the nearest of some others
const daysApart = (date, dates) => date ? Math.min(...dates.map(d => Math.round(Math.abs(new Date(d) - new Date(date)) / 86400000))) : Infinity;

const MatchingFrames = {
    props: ['setId'],
    emits: ['added', 'calibration'],

    data: () => ({ TIME_LIMITS, days: 0, dashDate, dashLights, SessionPages, result: null, loading: false, error: '', framing: '', overlap: 0.8, turned: 5, sameRig: true,
                   without: [], ticked: [], over: null, adding: false, message: '' }),

    computed: {
        // Each match with its best fit to the chosen framing, or to any of them
        all() {
            const dates = this.result.framings.filter((f, i) => this.framing === '' || i === this.framing).flatMap(f => f.dates);
            return this.result.matches.map((m, index) => {
                const apart = daysApart(m.date, dates);
                const fits = m.fits.map((fit, i) => ({ ...fit, i })).filter(fit => this.framing === '' || fit.i === this.framing);
                const fails = fits.map(fit => ({ ...fit, fails: {
                    overlap: fit.overlap < this.overlap,
                    turned: fit.turned > this.turned,
                    time: this.days > 0 && apart > this.days,
                    rig: this.sameRig && !this.isSameRig(m, this.result.framings[fit.i]),
                } })).sort((a, b) => this.count(a.fails) - this.count(b.fails) || b.overlap - a.overlap || a.turned - b.turned);
                return { ...m, index, apart, fit: fails[0] };
            }).filter(m => m.fit.overlap > 0);
        },
        fitting() { return this.all.filter(m => !this.count(m.fit.fails)); },
        filterNames() { return [...new Set(this.fitting.flatMap(m => m.filters.map(f => f.name)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })); },
        shown() {
            return this.fitting.map(m => ({ ...m, filters: m.filters.filter(f => !this.without.includes(f.name)) })).filter(m => m.filters.length);
        },
        chosen() { return !this.result ? [] : this.shown.filter(m => this.ticked.includes(m.index)); },
        fileIds() { return this.chosen.flatMap(m => m.filters.flatMap(f => f.file_ids)); },
        hidden() {
            const only = (key) => this.all.filter(m => m.fit.fails[key] && this.count(m.fit.fails) === 1).length;
            return [[only('rig'), 'with other equipment'], [only('turned'), `turned more than ${this.turned}°`], [only('overlap'), 'with less overlap'], [only('time'), 'from another time']]
                .filter(([n]) => n).map(([n, why]) => `${n} ${why}`).join(', ');
        },

        // The part of the sky around the framings and the matches that are shown
        map() {
            const own = this.result.framings.map((f, i) => ({ ...f, i })).filter(f => f.outline && (this.framing === '' || f.i === this.framing));
            if (!own.length || !this.shown.length || this.shown.some(m => !m.outline)) return null;
            const points = [...own, ...this.shown].flatMap(f => f.outline);
            const [xs, ys] = [0, 1].map(k => points.map(p => p[k])), [left, top] = [Math.min(...xs), Math.min(...ys)];
            const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top], edge = Math.max(width, height) * 0.03;
            return { box: [left - edge, top - edge, width + 2 * edge, height + 2 * edge].join(' '), own,
                     // Small frames are on top of large ones, so that each can be reached
                     shapes: [...this.shown].sort((a, b) => outlineArea(b.outline) - outlineArea(a.outline)),
                     marked: this.shown.find(m => m.index === this.over) };
        },
    },

    template: `
        <section aria-label="Matching frames">
            <div class="flex items-center justify-between gap-3">
                <h4 class="text-sm font-semibold">Matching frames</h4>
                <button v-if="result || loading" type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
            </div>
            <p class="text-sm text-gray-600 mt-1">Light frames that aren't in this set, but point at the same place with the same camera angle. The name of their target doesn't matter.</p>
            <button v-if="!result" type="button" class="dash-button small mt-3" :disabled="loading" @click="search">{{ loading ? 'Searching…' : 'Find matching frames' }}</button>
            <p v-if="error" role="alert" class="mt-3 text-sm text-red-700">{{ error }}</p>

            <template v-if="result">
                <p v-if="!result.framings.length" class="mt-3 text-sm">AstroCat doesn't know where this set's light frames point, so there is nothing to compare with.</p>
                <template v-else>
                    <div class="match-limits">
                        <label v-if="result.framings.length > 1">Compare with
                            <select v-model="framing">
                                <option value="">Any framing of this set</option>
                                <option v-for="(f, i) in result.framings" :key="i" :value="i">{{ f.targets.join(', ') }} · {{ f.camera }} · {{ f.telescope }} · {{ f.rotation }}° ({{ f.lights }} lights)</option>
                            </select>
                        </label>
                        <label>Overlap
                            <select v-model.number="overlap"><option v-for="n in [0.95, 0.9, 0.8, 0.5, 0.25]" :key="n" :value="n">at least {{ Math.round(n * 100) }}%</option></select>
                        </label>
                        <label>Rotation
                            <select v-model.number="turned"><option v-for="n in [1, 2, 5, 10, 20]" :key="n" :value="n">within {{ n }}°</option><option :value="90">any</option></select>
                        </label>
                        <label>Taken
                            <select v-model.number="days"><option :value="0">any time</option><option v-for="[n, name] in TIME_LIMITS" :key="n" :value="n">within {{ name }}</option></select>
                        </label>
                        <label class="match-check"><input v-model="sameRig" type="checkbox">Same camera and telescope</label>
                    </div>
                    <div v-if="filterNames.length > 1" class="flex flex-wrap items-center gap-x-5 text-sm">
                        <label v-for="name in filterNames" :key="name" class="add-choice"><input type="checkbox" :checked="!without.includes(name)" @change="useFilter(name, $event.target.checked)">{{ name }}</label>
                    </div>

                    <p class="text-sm mt-2" aria-live="polite">
                        <strong>{{ shown.length ? dashCount(shown.length, 'match', 'matches') + ', ' + total(shown) : 'No matching frames' }}</strong>
                        <span v-if="hidden" class="text-gray-600"> · Not shown: {{ hidden }}</span>
                    </p>
                    <p v-if="result.unsolved" class="text-sm text-gray-600">{{ dashCount(result.unsolved, 'target') }} of your imaging sessions can't be compared yet, because their position isn't known.</p>

                    <div v-if="shown.length" class="flex flex-wrap gap-6 mt-2">
                        <div v-if="map" style="flex: 1 1 240px; max-width: 360px; min-width: 0">
                            <svg class="sky-framings" :class="{ dimmed: map.marked }" :viewBox="map.box" role="img" aria-label="Map of the matches around the framing of this set. North is up, east is left.">
                                <polygon v-for="m in map.shapes" :key="m.index" class="sky-framing" :points="m.outline.join(' ')" vector-effect="non-scaling-stroke" @mouseenter="over = m.index" @mouseleave="over = null" @click="tick(m, !ticked.includes(m.index))"></polygon>
                                <polygon v-if="map.marked" class="sky-framing marked" :points="map.marked.outline.join(' ')" vector-effect="non-scaling-stroke"></polygon>
                                <polygon v-for="f in map.own" :key="'own' + f.i" :points="f.outline.join(' ')" fill="none" stroke="#ffffff" stroke-dasharray="5 4" vector-effect="non-scaling-stroke" pointer-events="none"></polygon>
                            </svg>
                            <p class="text-xs text-gray-600 mt-1">North is up, east is left. The dashed line is this set.</p>
                        </div>
                        <div style="flex: 2 1 320px; min-width: 0">
                            <label v-if="shown.length > 1" class="add-choice text-sm font-semibold">
                                <input type="checkbox" :checked="chosen.length === shown.length" :indeterminate.prop="chosen.length > 0 && chosen.length < shown.length" @change="ticked = $event.target.checked ? shown.map(m => m.index) : []">All
                            </label>
                            <ul class="text-sm">
                                <li v-for="m in shown" :key="m.index" class="match-row" :class="{ 'framing-marked': over === m.index }" @mouseenter="over = m.index" @mouseleave="over = null">
                                    <input :id="'match' + m.index" type="checkbox" :checked="ticked.includes(m.index)" @change="tick(m, $event.target.checked)">
                                    <div style="min-width: 0">
                                        <label :for="'match' + m.index" class="cursor-pointer">
                                            <strong>{{ m.date ? dashDate(m.date) : 'No date' }} · {{ m.name }}</strong> · {{ [m.camera, m.telescope].filter(Boolean).join(' · ') }}
                                            <span class="block">{{ total([m]) }} <span class="text-gray-600">({{ filtersOf(m) }})</span></span>
                                            <span class="block text-gray-600">{{ Math.floor(m.fit.overlap * 100) }}% overlap, turned {{ m.fit.turned }}°, {{ apartText(m.apart) }}<template v-if="!m.exact"> · approximate, from the position in the file headers</template></span>
                                            <span class="block text-gray-600">Quality: {{ qualityOf(m) }}</span>
                                        </label>
                                        <span v-if="m.sets.length" class="block text-gray-600">Used in <template v-for="([id, name], i) in m.sets" :key="id">{{ i ? ', ' : '' }}<a class="text-blue-600 hover:underline" :href="SessionPages.address('processing-set', id)" :target="SessionPages.tabOf('processing-set')">{{ name }}</a></template></span>
                                        <a class="text-blue-600 hover:underline" :href="SessionPages.address('imaging-session', m.session_id)" :target="SessionPages.tabOf('imaging-session')">Imaging session</a>
                                    </div>
                                </li>
                            </ul>
                        </div>
                    </div>
                </template>
                <div class="flex flex-wrap items-center gap-3 mt-3 text-sm">
                    <strong v-if="chosen.length" aria-live="polite">{{ total(chosen) }}</strong>
                    <button v-if="shown.length" type="button" class="dash-button small primary" :disabled="!chosen.length || adding" @click="add">{{ adding ? 'Adding…' : 'Add to this set' }}</button>
                    <button type="button" class="dash-button small" :disabled="loading || adding" @click="search">{{ loading ? 'Searching…' : 'Search again' }}</button>
                    <button type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
                </div>
            </template>
            <p v-if="message" role="status" class="mt-3 text-sm">{{ message }} <button type="button" class="text-blue-600 hover:underline" @click="$emit('calibration')">Find their calibration frames</button></p>
        </section>
    `,

    methods: {
        dashCount,
        // From the nearest night of the set
        apartText: (days) => !Number.isFinite(days) ? 'date unknown' : days ? `${dashCount(days, 'day')} apart` : 'same night',
        count: (fails) => Object.values(fails).filter(Boolean).length,
        isSameRig: (a, b) => a.camera === b.camera && a.telescope === b.telescope,
        filtersOf: ({ filters }) => filters.map(f => filters.length > 1 ? `${f.name} ${(f.seconds / 3600).toFixed(1)} h` : f.name).join(', '),
        // The middle frame's figures, as under Quality
        qualityOf({ filters }) {
            const frames = filters.flatMap(f => f.quality), measured = frames.filter(f => f.state !== 'waiting');
            if (!measured.length) return 'not measured yet';
            const middle = (name) => {
                const values = measured.map(f => f[name]).filter(v => v !== null).sort((a, b) => a - b), half = values.length / 2;
                return values.length ? (values[Math.ceil(half) - 1] + values[Math.floor(half)]) / 2 : null;
            };
            const q = Object.fromEntries(['pixels', 'size', 'eccentricity', 'signal'].map(name => [name, middle(name)]));
            const few = measured.filter(f => f.state === 'few stars').length, left = frames.length - measured.length;
            return [`${qualityText.size(q)} stars`, `eccentricity ${qualityText.eccentricity(q)}`, `signal ${qualityText.signal(q)}`,
                    `${measured.filter(f => f.flagged).length.toLocaleString()} of ${frames.length.toLocaleString()} flagged`,
                    few && `${few.toLocaleString()} with too few stars`, left && `${left.toLocaleString()} not measured yet`].filter(Boolean).join(' · ');
        },
        total(matches) {
            const parts = matches.flatMap(m => m.filters);
            return dashLights(parts.reduce((sum, f) => sum + f.file_ids.length, 0), parts.reduce((sum, f) => sum + f.seconds, 0));
        },
        tick({ index }, on) { this.ticked = this.ticked.filter(i => i !== index).concat(on ? index : []); },
        useFilter(name, on) { this.without = this.without.filter(n => n !== name).concat(on ? [] : name); },

        // Back to the button, with nothing ticked and the limits as they were at first
        close() {
            this.request = (this.request || 0) + 1;  // ignore a reply that is still on its way
            Object.assign(this, this.$options.data());
        },

        async search() {
            const request = this.request = (this.request || 0) + 1;
            this.loading = true;
            this.error = '';
            try {
                const { data } = await ApiService.processingSessions.getMatchingFrames(this.setId);
                if (request !== this.request) return;
                Object.assign(this, { result: data, ticked: [], over: null });
                if (this.framing !== '' && !data.framings[this.framing]) this.framing = '';
            } catch (error) {
                if (request === this.request) this.error = `Failed to search: ${error.response?.data?.detail || error.message}`;
            } finally {
                if (request === this.request) this.loading = false;
            }
        },

        async add() {
            this.adding = true;
            this.message = this.error = '';
            const added = this.total(this.chosen);
            try {
                await ApiService.processingSessions.addFiles(this.setId, this.fileIds);
            } catch (error) {
                this.error = `Failed to add the frames: ${error.response?.data?.detail || error.message}`;
                return;
            } finally {
                this.adding = false;
            }
            this.message = `Added ${added}.`;
            this.$emit('added');
            await this.search();
        },
    },
};

window.MatchingFrames = MatchingFrames;

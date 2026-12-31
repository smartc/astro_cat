/**
 * On the page of a processing set: panels that make a mosaic with its light frames.
 * A panel counts when it overlaps the set, or another panel that counts. So a corner of a mosaic is
 * found through the panels between it and the set.
 */

const MosaicPanels = {
    props: ['setId'],
    emits: ['added', 'calibration'],

    data: () => ({ TIME_LIMITS, days: 0, dashDate, dashLights, SessionPages, result: null, loading: false, error: '', overlap: 0.1, turned: 5, sameRig: true,
                   without: [], ticked: [], over: null, adding: false, message: '' }),

    computed: {
        rigs() { return this.result.own.map(f => this.rig(f)); },

        dates() { return this.result.own.flatMap(f => f.dates); },

        // How each panel is reached: { panel: its neighbour with the largest overlap among those nearer to the set }
        reached() {
            const { panels } = this.result, reached = new Map();
            let last = this.result.own.map((f, i) => 'own' + i);
            while (last.length) {
                const next = [];
                for (const [i, panel] of panels.entries()) {
                    if (reached.has(i) || (this.sameRig && !this.rigs.includes(this.rig(panel))) || !panel.sessions.some(this.inTime)) continue;
                    const [best] = panel.neighbours.filter(n => last.includes(n.to) && this.fits(n)).sort((a, b) => b.overlap - a.overlap);
                    if (best) next.push([i, best]);
                }
                for (const [i, best] of next) reached.set(i, best);
                last = next.map(([i]) => i);
            }
            return reached;
        },
        // The panels in the order they were reached, with a letter each
        all() {
            return [...this.reached].map(([index, from], i) => ({ ...this.result.panels[index], sessions: this.result.panels[index].sessions.filter(this.inTime), index, from, letter: this.letter(i) }));
        },
        filterNames() {
            return [...new Set(this.all.flatMap(p => p.sessions.flatMap(s => s.filters.map(f => f.name))))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        },
        shown() {
            return this.all.map(p => ({ ...p, sessions: p.sessions.map(s => ({ ...s, filters: s.filters.filter(f => !this.without.includes(f.name)) })).filter(s => s.filters.length) }))
                .filter(p => p.sessions.length);
        },
        sessions() { return this.shown.flatMap(p => p.sessions); },
        chosen() { return !this.result ? [] : this.sessions.filter(s => this.ticked.includes(s.key)); },
        chosenPanels() { return this.shown.filter(p => p.sessions.some(s => this.ticked.includes(s.key))); },
        fileIds() { return this.chosen.flatMap(s => s.filters.flatMap(f => f.file_ids)); },

        // What the limits leave out of the panels that touch the set
        hidden() {
            const near = this.result.panels.filter((p, i) => !this.reached.has(i)).map(p => ({ p, n: p.neighbours.filter(n => typeof n.to === 'string') })).filter(({ n }) => n.length);
            const other = near.filter(({ p }) => this.sameRig && !this.rigs.includes(this.rig(p))), late = near.filter(x => !other.includes(x) && !x.p.sessions.some(this.inTime));
            const rest = near.filter(x => !other.includes(x) && !late.includes(x));
            const turned = rest.filter(({ n }) => n.some(n => n.overlap >= this.overlap));
            return [[other.length, 'with other equipment'], [turned.length, `turned more than ${this.turned}°`], [rest.length - turned.length, 'with less overlap'], [late.length, 'from another time']]
                .filter(([n]) => n).map(([n, why]) => `${n} ${why}`).join(', ');
        },

        map() {
            const own = this.result.own.filter(f => f.outline);
            if (!own.length || !this.shown.length || this.shown.some(p => !p.outline)) return null;
            const points = [...own, ...this.shown].flatMap(f => f.outline);
            const [xs, ys] = [0, 1].map(k => points.map(p => p[k])), [left, top] = [Math.min(...xs), Math.min(...ys)];
            const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top], edge = Math.max(width, height) * 0.03;
            return { box: [left - edge, top - edge, width + 2 * edge, height + 2 * edge].join(' '), own, letters: Math.max(width, height) * 0.05,
                     shapes: this.shown.map(p => ({ ...p, middle: [0, 1].map(k => p.outline.reduce((sum, c) => sum + c[k], 0) / 4) })).sort((a, b) => outlineArea(b.outline) - outlineArea(a.outline)),
                     marked: this.shown.find(p => p.index === this.over) };
        },
    },

    template: `
        <section aria-label="Mosaic panels">
            <div class="flex items-center justify-between gap-3">
                <h4 class="text-sm font-semibold">Mosaic panels</h4>
                <button v-if="result || loading" type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
            </div>
            <p class="text-sm text-gray-600 mt-1">Light frames beside those of this set, with the same camera angle. Panels that only touch another panel are found too.</p>
            <button v-if="!result" type="button" class="dash-button small mt-3" :disabled="loading" @click="search">{{ loading ? 'Searching…' : 'Find mosaic panels' }}</button>
            <p v-if="error" role="alert" class="mt-3 text-sm text-red-700">{{ error }}</p>

            <template v-if="result">
                <p v-if="!result.own.length" class="mt-3 text-sm">AstroCat doesn't know where this set's light frames point, so there is nothing to compare with.</p>
                <template v-else>
                    <div class="match-limits">
                        <label>Overlap
                            <select v-model.number="overlap"><option v-for="n in [0.05, 0.1, 0.15, 0.2, 0.3]" :key="n" :value="n">at least {{ Math.round(n * 100) }}%</option></select>
                        </label>
                        <label>Rotation
                            <select v-model.number="turned"><option v-for="n in [2, 5, 10, 20]" :key="n" :value="n">within {{ n }}°</option><option :value="90">any</option></select>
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
                        <strong>{{ shown.length ? dashCount(shown.length, 'panel') + ', ' + total(sessions) : 'No mosaic panels' }}</strong>
                        <span v-if="hidden" class="text-gray-600"> · Not shown: {{ hidden }}</span>
                    </p>
                    <p v-if="result.unsolved" class="text-sm text-gray-600">{{ dashCount(result.unsolved, 'target') }} of your imaging sessions can't be compared yet, because their position isn't known.</p>

                    <div v-if="shown.length" class="flex flex-wrap gap-6 mt-2">
                        <div v-if="map" class="mosaic-map">
                            <svg class="sky-framings" :class="{ dimmed: map.marked }" :viewBox="map.box" role="img" aria-label="Map of the panels around this set. North is up, east is left.">
                                <polygon v-for="p in map.shapes" :key="p.index" class="sky-framing" :points="p.outline.join(' ')" vector-effect="non-scaling-stroke" @mouseenter="over = p.index" @mouseleave="over = null" @click="tickPanel(p, !allOf(p))"></polygon>
                                <polygon v-if="map.marked" class="sky-framing marked" :points="map.marked.outline.join(' ')" vector-effect="non-scaling-stroke"></polygon>
                                <polygon v-for="(f, i) in map.own" :key="'own' + i" :points="f.outline.join(' ')" fill="none" stroke="#ffffff" stroke-dasharray="5 4" vector-effect="non-scaling-stroke" pointer-events="none"></polygon>
                                <text v-for="p in map.shapes" :key="'letter' + p.index" :x="p.middle[0]" :y="p.middle[1]" :font-size="map.letters" :opacity="over === null || over === p.index ? 1 : 0.3" text-anchor="middle" dominant-baseline="central" fill="#fff" font-weight="700" pointer-events="none">{{ p.letter }}</text>
                            </svg>
                            <p class="text-xs text-gray-600 mt-1">North is up, east is left. The dashed line is this set.</p>
                        </div>
                        <div style="flex: 2 1 320px; min-width: 0">
                            <label v-if="shown.length > 1" class="add-choice text-sm font-semibold">
                                <input type="checkbox" :checked="chosen.length === sessions.length" :indeterminate.prop="chosen.length > 0 && chosen.length < sessions.length" @change="ticked = $event.target.checked ? sessions.map(s => s.key) : []">All
                            </label>
                            <ul class="text-sm">
                                <li v-for="p in shown" :key="p.index" class="match-row" :class="{ 'framing-marked': over === p.index }" @mouseenter="over = p.index" @mouseleave="over = null">
                                    <input :id="'panel' + p.index" type="checkbox" :checked="allOf(p)" :indeterminate.prop="!allOf(p) && chosenPanels.some(c => c.index === p.index)" @change="tickPanel(p, $event.target.checked)">
                                    <div style="min-width: 0; flex: 1">
                                        <label :for="'panel' + p.index" class="cursor-pointer">
                                            <strong>Panel {{ p.letter }} · {{ [...new Set(p.sessions.map(s => s.name))].join(', ') }}</strong> · {{ [p.camera, p.telescope].filter(Boolean).join(' · ') }}
                                            <span class="block">{{ total(p.sessions) }} <span class="text-gray-600">({{ filtersOf(merged(p)) }})</span></span>
                                            <span class="block text-gray-600">{{ placeOf(p) }}<template v-if="!p.exact"> · approximate, from the position in the file headers</template></span>
                                            <span class="block text-gray-600">Quality: {{ qualityOf(merged(p)) }}</span>
                                        </label>
                                        <details>
                                            <summary class="cursor-pointer text-blue-600 py-1">{{ dashCount(p.sessions.length, 'imaging session') }}</summary>
                                            <div v-for="s in p.sessions" :key="s.key" class="flex gap-2 py-1">
                                                <input :id="'part' + s.key" type="checkbox" :checked="ticked.includes(s.key)" @change="tick([s], $event.target.checked)">
                                                <div style="min-width: 0">
                                                    <label :for="'part' + s.key" class="cursor-pointer">{{ s.date ? dashDate(s.date) : 'No date' }} · {{ total([s]) }} <span class="text-gray-600">({{ filtersOf(s) }}) · {{ apartText(daysApart(s.date, dates)) }}</span></label>
                                                    <span v-if="s.sets.length" class="block text-gray-600">Used in <template v-for="([id, name], i) in s.sets" :key="id">{{ i ? ', ' : '' }}<a class="text-blue-600 hover:underline" :href="SessionPages.address('processing-set', id)" :target="SessionPages.tabOf('processing-set')">{{ name }}</a></template></span>
                                                    <a class="block text-blue-600 hover:underline" :href="SessionPages.address('imaging-session', s.session_id)" :target="SessionPages.tabOf('imaging-session')">Imaging session</a>
                                                </div>
                                            </div>
                                        </details>
                                    </div>
                                </li>
                            </ul>
                        </div>
                    </div>
                </template>
                <p v-if="chosen.length" class="mt-3 text-sm text-gray-600">Stack each panel separately, for example in a set of its own. In one set, WBPP stacks panels with the same filter together, unless a grouping keyword tells them apart.</p>
                <div class="flex flex-wrap items-center gap-3 mt-3 text-sm">
                    <strong v-if="chosen.length" aria-live="polite">{{ dashCount(chosenPanels.length, 'panel') }}, {{ total(chosen) }}</strong>
                    <template v-if="shown.length">
                        <button type="button" class="dash-button small primary" :disabled="!chosen.length || adding" @click="add">{{ adding ? 'Adding…' : 'Add to this set' }}</button>
                        <button type="button" class="dash-button small" :disabled="!chosen.length || adding" @click="newSet">New set…</button>
                    </template>
                    <button type="button" class="dash-button small" :disabled="loading || adding" @click="search">{{ loading ? 'Searching…' : 'Search again' }}</button>
                    <button type="button" class="dash-button small" :disabled="adding" @click="close">{{ chosen.length || loading ? 'Cancel' : 'Close' }}</button>
                </div>
            </template>
            <p v-if="message" role="status" class="mt-3 text-sm">{{ message }} <button type="button" class="text-blue-600 hover:underline" @click="$emit('calibration')">Find their calibration frames</button></p>
        </section>
    `,

    methods: {
        dashCount,
        daysApart,
        total: MatchingFrames.methods.total,
        filtersOf: MatchingFrames.methods.filtersOf,
        qualityOf: MatchingFrames.methods.qualityOf,
        useFilter: MatchingFrames.methods.useFilter,
        close: MatchingFrames.methods.close,
        add: MatchingFrames.methods.add,

        apartText: MatchingFrames.methods.apartText,
        inTime(session) { return !this.days || daysApart(session.date, this.dates) <= this.days; },

        rig: ({ camera, telescope }) => `${camera}|${telescope}`,
        fits(n) { return n.overlap >= this.overlap && n.turned <= this.turned; },
        letter: (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26),

        // All sessions of a panel as one, by filter
        merged({ sessions }) {
            const filters = {};
            for (const f of sessions.flatMap(s => s.filters)) {
                const sum = filters[f.name] ||= { name: f.name, seconds: 0, file_ids: [], quality: [] };
                sum.seconds += f.seconds;
                sum.file_ids.push(...f.file_ids);
                sum.quality.push(...f.quality);
            }
            return { filters: Object.values(filters).sort((a, b) => b.seconds - a.seconds) };
        },
        placeOf({ from, direction }) {
            const beside = typeof from.to === 'string' ? 'this set' : `panel ${this.all.find(p => p.index === from.to).letter}`;
            return `${direction} of this set · ${Math.floor(from.overlap * 100)}% overlap with ${beside}, turned ${from.turned}°`;
        },

        allOf(p) { return p.sessions.every(s => this.ticked.includes(s.key)); },
        tick(sessions, on) {
            const keys = sessions.map(s => s.key);
            this.ticked = this.ticked.filter(k => !keys.includes(k)).concat(on ? keys : []);
        },
        tickPanel(p, on) { this.tick(p.sessions, on); },

        async search() {
            const request = this.request = (this.request || 0) + 1;
            this.loading = true;
            this.error = '';
            try {
                const { data } = await ApiService.processingSessions.getMosaicPanels(this.setId);
                if (request === this.request) Object.assign(this, { result: data, ticked: [], over: null });
            } catch (error) {
                if (request === this.request) this.error = `Failed to search: ${error.response?.data?.detail || error.message}`;
            } finally {
                if (request === this.request) this.loading = false;
            }
        },

        newSet() {
            const modals = this.$root.$refs.processingModals, names = [...new Set(this.chosen.map(s => s.name))].join(', ');
            modals.newSessionFromFiles = { name: `${names} panel ${this.chosenPanels.map(p => p.letter).join(', ')}`, notes: '' };
            this.$root.selectedFiles = this.fileIds;
            modals.showAddToNewModal = true;
        },
    },
};

window.MosaicPanels = MosaicPanels;

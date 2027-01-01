/**
 * A light frame with the catalog objects in it, and the list beside it.
 */

const SKY_LABELS = 12;  // most labels on one picture
const SKY_LISTED = 8;   // objects listed before "Show all"

const arcminutes = (size) => size >= 60 ? `${Math.round(size / 6) / 10}°` : `${Math.round(size * 10) / 10}′`;

// In the form that N.I.N.A. reads when it's pasted into its RA or Dec field
const skyPosition = (ra, dec) => {
    const two = (n) => String(n).padStart(2, '0');
    const tenths = Math.round(ra / 15 * 36000) % 864000, seconds = Math.round(Math.abs(dec) * 3600);
    return `${two(Math.floor(tenths / 36000))}h ${two(Math.floor(tenths / 600) % 60)}m ${(tenths % 600 / 10).toFixed(1).padStart(4, '0')}s `
        + `${dec < 0 ? '-' : '+'}${two(Math.floor(seconds / 3600))}° ${two(Math.floor(seconds / 60) % 60)}' ${two(seconds % 60)}"`;
};

// Without HTTPS browsers have no clipboard, but they can still copy selected text
const copyText = async (text, near) => {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const field = document.createElement('textarea');
    field.value = text;
    field.style.cssText = 'position: fixed; top: 0; opacity: 0';
    near.parentElement.appendChild(field);  // inside the dialog, which keeps the focus
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    near.focus();
    if (!copied) throw new Error('Copying is not allowed');
};

// Where a frame points. A click on the coordinates or the angle copies them
const SkyPlace = {
    props: ['ra', 'dec', 'rotation'],
    data: () => ({ copied: '' }),
    computed: { position() { return skyPosition(this.ra, this.dec); } },
    template: `
        <span class="inline-flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600">
            <span>Center <button type="button" class="copy-field" title="Click to copy the coordinates" @click="copy('coordinates', position, $event)">{{ position }}</button></span>
            <span>Rotation <button type="button" class="copy-field" title="Click to copy the angle" @click="copy('angle', String(rotation), $event)">{{ rotation }}°</button></span>
            <span role="status">{{ copied }}</span>
        </span>
    `,
    methods: {
        async copy(what, text, event) {
            try {
                await copyText(text, event.currentTarget);
                this.copied = `Copied the ${what}.`;
            } catch (error) {
                this.copied = "Your browser didn't allow copying. Select the text instead.";
            }
            clearTimeout(this.timer);
            this.timer = setTimeout(() => { this.copied = ''; }, 4000);
        },
    },
    beforeUnmount() { clearTimeout(this.timer); },
};

const SkyPicture = {
    components: { 'dash-picture': DashPicture, 'sky-place': SkyPlace },
    props: ['src', 'alt', 'sky'],

    data: () => ({ labels: true, all: false, picked: null, width: 0, state: 'loading' }),

    watch: { src() { this.state = 'loading'; } },

    computed: {
        listed() { return this.all ? this.sky.objects : this.sky.objects.slice(0, SKY_LISTED); },

        // Objects with an outline on the picture. The label goes where it fits, or is left out
        drawn() {
            const { width: w, height: h, objects } = this.sky;
            const scale = (this.width || 640) / w;
            const taken = [{ x: w - 90 / scale, y: h - 90 / scale, w: 90 / scale, h: 90 / scale }];  // the compass
            const fits = (box) => box.x >= 0 && box.y >= 0 && box.x + box.w <= w && box.y + box.h <= h
                && !taken.some(t => box.x < t.x + t.w && t.x < box.x + box.w && box.y < t.y + t.h && t.y < box.y + box.h);
            const result = [];
            for (const o of objects) {
                const isPicked = o.name === this.picked;
                if (result.length >= SKY_LABELS && !isPicked) continue;
                // Small objects still need a circle that can be seen
                const rx = Math.max(o.rx, 9 / scale), ry = Math.max(o.ry, 9 / scale);
                const cx = o.x * w, cy = o.y * h, turn = o.turn * Math.PI / 180;
                const up = Math.hypot(rx * Math.sin(turn), ry * Math.cos(turn)), side = Math.hypot(rx * Math.cos(turn), ry * Math.sin(turn));
                const tw = (o.name.length * 7.5 + 14) / scale, th = 22 / scale, gap = 3 / scale;
                const spots = [[cx - tw / 2, cy + up + gap], [cx - tw / 2, cy - up - gap - th], [cx + side + gap, cy - th / 2],
                               [cx - side - gap - tw, cy - th / 2], [cx - tw / 2, cy - th / 2]].map(([x, y]) => ({ x, y, w: tw, h: th }));
                const spot = spots.find(fits);
                if (!spot && !isPicked) continue;
                if (spot) taken.push(spot);
                result.push({
                    ...o, isPicked, cx, cy, rx, ry,
                    label: spot && { left: `${spot.x / w * 100}%`, top: `${spot.y / h * 100}%` },
                    color: isPicked ? '#ffffff' : o.kind === 'star' ? '#fde68a' : o.kind === 'dark nebula' ? '#c4b5fd' : '#7dd3fc',
                });
            }
            // The picked one is drawn last, on top
            return result.sort((a, b) => a.isPicked - b.isPicked);
        },

        compass() {
            return [['N', this.sky.north], ['E', this.sky.east]].map(([letter, [x, y]]) => ({
                letter, x2: 50 + x * 27, y2: 50 + y * 27, tx: 50 + x * 38, ty: 50 + y * 38,
            }));
        },
    },

    template: `
        <div class="flex flex-wrap gap-6">
            <div style="flex: 999 1 460px; min-width: 0">
                <div ref="picture" class="relative overflow-hidden rounded-lg" :style="{ aspectRatio: sky.width + ' / ' + sky.height, background: '#0b1020' }">
                    <dash-picture style="aspect-ratio: auto; height: 100%" :src="src" :alt="alt" @ready="state = 'ready'" @failed="state = 'failed'"></dash-picture>
                    <p v-if="state === 'loading'" class="absolute inset-0 flex items-center justify-center text-sm text-gray-300" role="status">Loading the picture…</p>
                    <template v-if="labels && state === 'ready'">
                        <svg :viewBox="'0 0 ' + sky.width + ' ' + sky.height" aria-hidden="true" class="absolute inset-0 w-full h-full">
                            <ellipse v-for="o in drawn" :key="o.name" :cx="o.cx" :cy="o.cy" :rx="o.rx" :ry="o.ry"
                                     :transform="'rotate(' + o.turn + ' ' + o.cx + ' ' + o.cy + ')'" fill="none" :stroke="o.color"
                                     :stroke-width="o.isPicked ? 3 : 1.5" vector-effect="non-scaling-stroke"></ellipse>
                        </svg>
                        <template v-for="o in drawn" :key="o.name">
                            <span v-if="o.label" class="sky-label" aria-hidden="true" :style="{ ...o.label, color: o.color }">{{ o.name }}</span>
                        </template>
                    </template>
                    <svg v-if="state === 'ready'" viewBox="0 0 100 100" role="img" aria-label="Directions of north and east" class="sky-compass">
                        <circle cx="50" cy="50" r="49" fill="#0b1020" fill-opacity="0.78"></circle>
                        <template v-for="d in compass" :key="d.letter">
                            <line x1="50" y1="50" :x2="d.x2" :y2="d.y2" stroke="#ffffff" stroke-width="3"></line>
                            <text :x="d.tx" :y="d.ty" fill="#ffffff" font-size="17" font-weight="700" text-anchor="middle" dominant-baseline="central">{{ d.letter }}</text>
                        </template>
                    </svg>
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3 text-sm text-gray-600">
                    <button v-if="sky.objects.length" type="button" class="dash-button small" :aria-pressed="labels" @click="labels = !labels">{{ labels ? 'Hide labels' : 'Show labels' }}</button>
                    <span>{{ arcminutes(sky.field[0]) }} × {{ arcminutes(sky.field[1]) }}</span>
                    <span>{{ sky.scale }}″/px</span>
                    <slot name="links"></slot>
                </div>
                <sky-place class="mt-2" :ra="sky.ra" :dec="sky.dec" :rotation="sky.rotation"></sky-place>
            </div>
            <div style="flex: 1 1 210px; min-width: 0">
                <h5 class="text-sm font-semibold mb-1">In this frame</h5>
                <p v-if="!sky.objects.length" class="text-sm text-gray-600">No catalog objects.</p>
                <ul>
                    <li v-for="o in listed" :key="o.name">
                        <button type="button" class="w-full text-left text-sm px-2 py-1 rounded hover:bg-blue-50" :class="{ 'bg-blue-100': picked === o.name }"
                                :aria-pressed="picked === o.name" @click="pick(o)">
                            <strong>{{ o.name }}</strong>{{ o.common || o.also ? ' ' + (o.common || o.also) : '' }}
                            <span class="block text-xs text-gray-600">{{ o.kind }}<template v-if="o.size"> · {{ arcminutes(o.size[0]) }}<template v-if="o.size[1] !== o.size[0]"> × {{ arcminutes(o.size[1]) }}</template></template><template v-if="o.mag !== null"> · mag {{ o.mag }}</template><template v-if="o.partly"> · partly in the frame</template></span>
                        </button>
                    </li>
                </ul>
                <button v-if="sky.objects.length > ${SKY_LISTED}" type="button" class="dash-button small mt-2" :aria-expanded="all" @click="all = !all">{{ all ? 'Show fewer' : 'Show all ' + sky.objects.length }}</button>
            </div>
        </div>
    `,

    methods: {
        arcminutes,

        pick(object) {
            this.picked = this.picked === object.name ? null : object.name;
            if (this.picked) this.labels = true;
        },
    },

    mounted() {
        this.observer = new ResizeObserver(([entry]) => { this.width = entry.contentRect.width; });
        this.observer.observe(this.$refs.picture);
    },

    beforeUnmount() { this.observer.disconnect(); },
};

const FRAMINGS_LISTED = 3;  // framings listed before "Show all"

// How the light frames are framed, with a map. Pointing at a frame on the map or in the list marks it in both
// One target's light frames from one imaging session
const keyOf = (group) => `${group.session_id}|${group.object}`;

const outlineArea = (points) => Math.abs(points.reduce((sum, [x, y], i) => {
    const [a, b] = points[(i + 1) % points.length];
    return sum + x * b - a * y;
}, 0)) / 2;

const SkyFramings = {
    components: { 'sky-place': SkyPlace },
    props: ['framings', 'map', 'unplaced', 'busy'],
    emits: ['remove'],
    data: () => ({ all: false, picked: null, over: null, width: 0, open: [], ticked: [] }),

    watch: { framings() { this.all = false; this.picked = this.over = null; this.open = []; this.ticked = []; } },

    computed: {
        marked() { return this.over ?? this.picked; },
        listed() { return this.all ? this.framings : this.framings.slice(0, FRAMINGS_LISTED); },
        rows() {
            const rows = this.listed.map((f, index) => ({ ...f, index, title: [f.targets.join(', '), f.camera, f.telescope].filter(Boolean).join(' · ') }));
            return this.unplaced ? [...rows, { ...this.unplaced, index: null, title: 'Position not known' }] : rows;
        },
        chosen() { return this.framings.concat(this.unplaced || []).flatMap(f => f.sessions).filter(s => this.ticked.includes(keyOf(s))); },
        chosenText() { return dashLights(this.chosen.reduce((sum, s) => sum + s.lights, 0), this.chosen.reduce((sum, s) => sum + s.seconds, 0)); },
        severalTargets() { return new Set(this.framings.concat(this.unplaced || []).flatMap(f => f.sessions.map(s => s.name))).size > 1; },
        unit() { return this.map.width / (this.width || 400); },  // one pixel of the screen

        // Each number is on a corner of its frame, as far as possible from the other numbers
        frames() {
            const taken = [];
            return this.framings.map((f, index) => {
                const gap = ([x, y]) => Math.min(Infinity, ...taken.map(([a, b]) => Math.hypot(a - x, b - y)));
                const corner = f.outline.reduce((best, c) => gap(c) > gap(best) ? c : best);
                taken.push(corner);
                return { index, points: f.outline.join(' '), corner, area: this.area(f.outline) };
            });
        },
        // Small frames are on top of large ones, so that each can be reached
        shapes() { return [...this.frames].sort((a, b) => b.area - a.area); },
        objects() {
            const named = [];
            return this.map.objects.map(o => {
                const cx = o.x * this.map.width, cy = o.y * this.map.height, half = (o.name.length * 3.5 + 3) * this.unit;
                // The name is left out where it would be cut off, or on top of another
                const label = cx > half && cx + half < this.map.width
                    && !named.some(n => Math.abs(n.cx - cx) < n.half + half && Math.abs(n.cy - cy) < 14 * this.unit);
                if (label) named.push({ cx, cy, half });
                return { ...o, cx, cy, label, rx: Math.max(o.rx, 3 * this.unit), ry: Math.max(o.ry, 3 * this.unit) };
            });
        },
    },

    template: `
        <div>
            <div class="flex flex-wrap items-baseline justify-between gap-x-4">
                <h4 class="text-sm font-semibold">Framing of the light frames</h4>
                <span class="planner-links text-sm ml-auto"><slot name="link"></slot></span>
            </div>
            <div class="flex flex-wrap gap-6 mt-2">
                <div v-if="map" style="flex: 1 1 280px; max-width: 420px; min-width: 0">
                    <svg ref="map" class="sky-framings" :class="{ dimmed: marked !== null }" :viewBox="'0 0 ' + map.width + ' ' + map.height" role="img" :aria-label="'Map of ' + framings.length + ' framings. North is up, east is left.'" @mouseleave="over = null">
                        <g fill="none" stroke="#7dd3fc" stroke-opacity="0.55">
                            <ellipse v-for="o in objects" :key="o.name" :cx="o.cx" :cy="o.cy" :rx="o.rx" :ry="o.ry" :transform="'rotate(' + o.turn + ' ' + o.cx + ' ' + o.cy + ')'" vector-effect="non-scaling-stroke"></ellipse>
                        </g>
                        <polygon v-if="map.final" :points="map.final.join(' ')" fill="none" stroke="#ffffff" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"></polygon>
                        <polygon v-for="s in shapes" :key="s.index" class="sky-framing" :points="s.points" vector-effect="non-scaling-stroke" @mouseenter="over = s.index" @click="pick(s.index)"></polygon>
                        <polygon v-if="marked !== null" class="sky-framing marked" :points="frames[marked].points" vector-effect="non-scaling-stroke"></polygon>
                        <g pointer-events="none" text-anchor="middle" dominant-baseline="central" font-weight="600">
                            <text v-for="o in objects.filter(o => o.label)" :key="o.name" :x="o.cx" :y="o.cy" :font-size="11 * unit" fill="#bae6fd">{{ o.name }}</text>
                            <g v-for="f in frames" :key="f.index">
                                <circle :cx="f.corner[0]" :cy="f.corner[1]" :r="9 * unit" :fill="marked === f.index ? '#fbbf24' : '#e5e7eb'"></circle>
                                <text :x="f.corner[0]" :y="f.corner[1]" :font-size="11 * unit" fill="#111827">{{ f.index + 1 }}</text>
                            </g>
                        </g>
                    </svg>
                    <p class="text-xs text-gray-600 mt-1">North is up, east is left. {{ arcminutes(map.field[0]) }} across.<template v-if="map.final"> The dashed line is the final image.</template></p>
                </div>
                <div style="flex: 1 1 300px; min-width: 0">
                    <ul class="framing-list">
                        <li v-for="(f, i) in rows" :key="i" class="px-2 py-2 border-b border-gray-100" :class="{ 'framing-marked': map && f.index !== null && marked === f.index }" @mouseenter="over = f.index" @mouseleave="over = null">
                            <component :is="map && f.index !== null ? 'button' : 'span'" :type="map && f.index !== null ? 'button' : null" class="block w-full text-left text-sm" :aria-pressed="map && f.index !== null ? picked === f.index : null" @click="pick(f.index)" @focus="over = f.index" @blur="over = null">
                                <strong v-if="map && f.index !== null">{{ f.index + 1 }}. </strong>{{ f.title }}
                                <span class="block"><strong>{{ dashLights(f.lights, f.seconds) }}</strong> <span class="text-gray-600">({{ filtersOf(f) }})</span></span>
                            </component>
                            <sky-place v-if="f.index !== null" :ra="f.ra" :dec="f.dec" :rotation="f.rotation"></sky-place>
                            <button type="button" class="dash-button small mt-2" :aria-expanded="open.includes(i)" @click="toggle(i)">{{ open.includes(i) ? 'Hide' : 'Show' }} imaging sessions ({{ f.sessions.length }})</button>
                            <div v-if="open.includes(i)" class="mt-1 text-sm">
                                <label v-if="f.sessions.length > 1" class="add-choice font-semibold">
                                    <input type="checkbox" :checked="f.sessions.every(isTicked)" :indeterminate.prop="f.sessions.some(isTicked) && !f.sessions.every(isTicked)" @change="tick(f.sessions, $event.target.checked)">All of them
                                </label>
                                <label v-for="s in f.sessions" :key="s.session_id + s.object" class="add-choice">
                                    <input type="checkbox" :checked="isTicked(s)" @change="tick([s], $event.target.checked)">
                                    <span class="flex-1">{{ s.date ? dashDate(s.date) : 'No date' }}<template v-if="severalTargets"> · {{ s.name }}</template> · {{ s.filters.map(x => x.name).join(', ') }}</span>
                                    <span class="whitespace-nowrap">{{ dashLights(s.lights, s.seconds) }}</span>
                                </label>
                            </div>
                        </li>
                    </ul>
                    <button v-if="framings.length > ${FRAMINGS_LISTED}" type="button" class="dash-button small mt-2" :aria-expanded="all" @click="all = !all">{{ all ? 'Show fewer' : 'Show all ' + framings.length }}</button>
                    <div v-if="chosen.length" class="flex flex-wrap items-center gap-3 mt-3 text-sm">
                        <strong aria-live="polite">{{ chosenText }}</strong>
                        <button type="button" class="dash-button small" @click="ticked = []">Clear</button>
                        <button type="button" class="dash-button small danger" :disabled="busy" @click="$emit('remove', chosen)">Remove from set…</button>
                    </div>
                </div>
            </div>
        </div>
    `,

    methods: {
        arcminutes,
        area: outlineArea,
        dashDate,
        dashLights,
        filtersOf: ({ filters }) => filters.length === 1 ? filters[0].name : filters.map(f => `${f.name} ${(f.seconds / 3600).toFixed(1)} h`).join(', '),
        isTicked(session) { return this.ticked.includes(keyOf(session)); },
        tick(sessions, on) {
            const keys = sessions.map(keyOf);
            this.ticked = this.ticked.filter(key => !keys.includes(key)).concat(on ? keys : []);
        },
        toggle(row) { this.open = this.open.includes(row) ? this.open.filter(i => i !== row) : [...this.open, row]; },
        pick(index) {
            if (!this.map || index === null) return;
            this.picked = this.picked === index ? null : index;
            if (this.picked >= FRAMINGS_LISTED) this.all = true;
        },
    },

    mounted() {
        if (!this.$refs.map) return;
        this.observer = new ResizeObserver(([entry]) => { this.width = entry.contentRect.width; });
        this.observer.observe(this.$refs.map);
    },

    beforeUnmount() { this.observer?.disconnect(); },
};

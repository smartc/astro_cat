/**
 * The frame of a camera and telescope on the sky survey, or a mosaic of several frames.
 * Dragging it moves it over the sky, and dragging beside it moves the sky.
 */

// Aladin Lite is large, so it's only loaded when the framing is opened
let aladinLoading = null;
const loadAladin = () => aladinLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/api/planner/aladin.js';
    script.onload = () => A.init.then(() => resolve(A), reject);
    script.onerror = () => { aladinLoading = null; script.remove(); reject(new Error('Aladin Lite could not be loaded')); };
    document.head.appendChild(script);
});

// The sides of the frame in arcminutes
const plannerField = (gear, telescope, camera) => {
    const sensor = gear.sensors[camera], length = gear.focal_lengths[telescope];
    return sensor && length ? sensor.map(side => side / length * 3437.747) : null;
};

// Places on a frame in degrees, from arcminutes right and up of its middle.
// Its top points to an angle that is counted from north to east
const framePlaces = (ra, dec, rotation, places) => {
    const rad = Math.PI / 180, turn = rotation * rad, sin = Math.sin(dec * rad), cos = Math.cos(dec * rad);
    return places.map(([right, up]) => {
        const x = right / 60 * rad, y = up / 60 * rad;
        const east = y * Math.sin(turn) - x * Math.cos(turn), north = y * Math.cos(turn) + x * Math.sin(turn);
        const across = cos - north * sin;
        return [(ra + Math.atan2(east, across) / rad + 360) % 360, Math.atan2(sin + north * cos, Math.hypot(east, across)) / rad];
    });
};

// From the top left, clockwise
const frameCorners = (ra, dec, width, height, rotation) =>
    framePlaces(ra, dec, rotation, [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => [x * width / 2, y * height / 2]));

// The panels of a mosaic, row by row from the top left. North isn't in the same direction for all of them,
// so each has its own rotation, which keeps their sides parallel
const mosaicPanels = (ra, dec, [width, height], rotation, columns, rows, overlap) => {
    const rad = Math.PI / 180, across = width * (1 - overlap / 100), down = height * (1 - overlap / 100), panels = [];
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const x = (column - (columns - 1) / 2) * across, y = ((rows - 1) / 2 - row) * down;
            const [[a, d], [a1, d1]] = framePlaces(ra, dec, rotation, [[x, y], [x, y + 1]]);
            const angle = Math.atan2(Math.sin((a1 - a) * rad) * Math.cos(d1 * rad),
                Math.cos(d * rad) * Math.sin(d1 * rad) - Math.sin(d * rad) * Math.cos(d1 * rad) * Math.cos((a1 - a) * rad)) / rad;
            panels.push({ name: `Panel ${panels.length + 1}`, row, ra: a, dec: d, rotation: Math.round((angle + 360) * 10) % 3600 / 10 });
        }
    }
    return panels;
};

// The grid that is closest to the panels of a mosaic that was planned elsewhere, such as in N.I.N.A.
// Miss is how far the worst panel is from its place in the grid, in arcminutes
const mosaicAxes = (panels) => {
    const rad = Math.PI / 180, rotation = panels[0].rotation || 0, turn = rotation * rad, { ra, dec } = panels[0], sin = Math.sin(dec * rad), cos = Math.cos(dec * rad);
    // Arcminutes right and up of the first panel, which framePlaces turns back into positions
    const places = panels.map(p => {
        const d = p.dec * rad, a = (p.ra - ra) * rad, depth = sin * Math.sin(d) + cos * Math.cos(d) * Math.cos(a);
        const east = Math.cos(d) * Math.sin(a) / depth, north = (cos * Math.sin(d) - sin * Math.cos(d) * Math.cos(a)) / depth;
        return [(north * Math.sin(turn) - east * Math.cos(turn)) / rad * 60, (north * Math.cos(turn) + east * Math.sin(turn)) / rad * 60];
    });
    const middle = [0, 1].map(i => (Math.min(...places.map(p => p[i])) + Math.max(...places.map(p => p[i]))) / 2);
    const [center] = framePlaces(ra, dec, rotation, [middle]);
    return { rotation, places, ra: center[0], dec: center[1] };
};

const mosaicGrid = (panels, field) => {
    const { rotation, places, ra, dec } = mosaicAxes(panels);
    const [across, down] = field.map((side, i) => {
        const sorted = places.map(p => p[i]).sort((a, b) => a - b), span = sorted[sorted.length - 1] - sorted[0];
        const count = 1 + sorted.filter((v, n) => n && v - sorted[n - 1] > side * 0.3).length;
        return { count, overlap: count > 1 ? 1 - span / (count - 1) / side : null };
    });
    const overlaps = [across.overlap, down.overlap].filter(v => v !== null), mean = overlaps.reduce((sum, v) => sum + v, 0) / (overlaps.length || 1);
    const grid = { ra, dec, rotation: Math.round(rotation * 10) / 10, columns: Math.min(6, across.count), rows: Math.min(6, down.count),
                   overlap: overlaps.length ? Math.round(Math.min(60, Math.max(0, mean * 100))) : 20 };
    const own = mosaicPanels(ra, dec, field, grid.rotation, grid.columns, grid.rows, grid.overlap), cos = Math.cos(dec * Math.PI / 180);
    const miss = Math.max(...panels.map(p => Math.min(...own.map(o => Math.hypot(((p.ra - o.ra + 540) % 360 - 180) * cos, p.dec - o.dec) * 60))));
    return { ...grid, miss };
};

const EDGE = 40;  // pixels from the side of the view where dragging the frame moves the sky too
const EDGE_SPEED = 450;  // pixels in a second, right at the side

const PlannerFraming = {
    components: { 'sky-place': SkyPlace },
    // The wish is what a wish list has of this target, and the list is the one that is open
    props: { target: Object, gear: Object, wish: Object, lists: Array, list: Object },
    emits: ['save', 'rig'],

    data() {
        return { name: '', listId: this.wish?.list_id ?? this.list.id, telescope: '', camera: '', rotation: 0, columns: 1, rows: 1, overlap: 20, ra: this.target.ra, dec: this.target.dec, state: 'loading', hovered: false, held: null, miss: null };
    },

    computed: {
        // In arcminutes
        field() {
            // What was saved stays the same if the equipment is deleted
            const { wish } = this, saved = wish && wish.telescope === this.telescope && wish.camera === this.camera;
            return plannerField(this.gear, this.telescope, this.camera) || (saved ? [wish.width, wish.height] : null);
        },
        angle() { return typeof this.rotation === 'number' ? (this.rotation % 360 + 360) % 360 : 0; },
        // While a box is empty or wrong, the nearest that works
        grid() {
            const within = (value, low, high) => Math.min(high, Math.max(low, typeof value === 'number' ? value : low));
            return { columns: Math.round(within(this.columns, 1, 6)), rows: Math.round(within(this.rows, 1, 6)), overlap: within(this.overlap, 0, 60) };
        },
        // Of the whole mosaic, in arcminutes
        size() {
            if (!this.field) return null;
            const { columns, rows, overlap } = this.grid, step = 1 - overlap / 100;
            return [this.field[0] * (1 + (columns - 1) * step), this.field[1] * (1 + (rows - 1) * step)];
        },
        panels() {
            const { columns, rows, overlap } = this.grid;
            return this.field ? mosaicPanels(this.ra, this.dec, this.field, this.angle, columns, rows, overlap) : [];
        },
        framed() {
            if (!this.field || !this.name.trim()) return null;
            const { key, name, common, kind, size, mag, ra, dec } = this.target;
            return { list_id: this.listId, name: this.name.trim(), target: { key, name, common, kind, size, mag, ra, dec }, ra: this.ra, dec: this.dec, rotation: this.angle,
                     telescope: this.telescope, camera: this.camera, width: this.field[0], height: this.field[1], ...this.grid };
        },
        changed() { return !this.wish || Object.entries(this.framed || {}).some(([key, value]) =>
            key !== 'target' && (typeof value === 'number' ? Math.abs(value - this.wish[key]) > 1e-4 : value !== this.wish[key])); },
        names() {
            const own = (list, name) => list.includes(name) || !name ? list : [...list, name];
            return { telescopes: own(this.gear.telescopes, this.telescope), cameras: own(this.gear.cameras, this.camera) };
        },
        starFields() { return !!(this.gear.star_fields && plannerField(this.gear, this.telescope, this.camera) && this.panels.length); },
        strays() { return !!(this.field && this.target.mosaic && this.miss > 3); },
        // Where it was saved, or else the target in the catalog
        home() { return this.wish || this.target; },
        moved() { return Math.abs(this.ra - this.home.ra) > 1e-4 || Math.abs(this.dec - this.home.dec) > 1e-4; },
    },

    watch: {
        target: { immediate: true, handler() { this.reset(); } },
        size() {
            this.look();
            this.draw();
        },
        angle() { this.draw(); },
    },

    async mounted() {
        try {
            const A = await loadAladin();
            if (!this.$refs.sky) return;
            // Not in data(), because Vue would wrap all of it
            this.aladin = A.aladin(this.$refs.sky, {
                survey: `${location.origin}/api/planner/survey`, target: `${this.ra} ${this.dec < 0 ? '' : '+'}${this.dec}`, fov: this.view(), projection: 'TAN', cooFrame: 'ICRS',
                showReticle: false, showProjectionControl: false, showFullscreenControl: false, showCooLocation: false, showFrame: false, showLayersControl: false, log: false,
            });
            this.overlay = A.graphicOverlay({ color: '#c9d6e6', lineWidth: 2, name: 'Frame' });
            this.aladin.addOverlay(this.overlay);
            this.labels = A.catalog({ name: 'Panels', color: '#c9d6e6', sourceSize: 7, displayLabel: true, labelColumn: 'name', labelColor: '#fff', labelFont: '15px sans-serif' });
            this.aladin.addCatalog(this.labels);
            // It starts with the size of the window, and learns that of its box later,
            // and it only takes the new size in right after this, which would change a view that is set at once
            this.aladin.on('resizeChanged', () => setTimeout(() => {
                if (this.unseen || !this.visible()) this.look();
                else this.aladin.setFoV(this.view());
            }, 20));
            this.state = 'ready';
            this.draw();
        } catch (error) {
            console.error('Error loading Aladin Lite:', error);
            this.state = 'failed';
        }
    },

    methods: {
        sides: (size) => size.map(side => `${Math.round(side)}′`).join(' × '),

        visible() { return !!this.$refs.sky?.clientHeight; },

        // Shows the frame. Without a size, as in a hidden tab, Aladin Lite gets it wrong, so that waits until it's visible
        look() {
            if (!this.aladin) return;
            this.unseen = !this.visible();
            if (this.unseen) return;
            this.aladin.gotoRaDec(this.ra, this.dec);
            this.aladin.setFoV(this.view());
        },

        // Degrees across, so that the frame fits at any angle
        view() {
            const box = this.$refs?.sky, wide = box?.clientHeight ? Math.max(1, box.clientWidth / box.clientHeight) : 1.5;
            return Math.min(60, (this.size ? Math.hypot(...this.size) : 90) / 60 * 1.25 * wide);
        },

        place(event) {
            const box = this.$refs.sky.getBoundingClientRect();
            return [Math.min(box.width, Math.max(0, event.clientX - box.left)), Math.min(box.height, Math.max(0, event.clientY - box.top))];
        },

        // Whether the pointer is on the frame or mosaic, and not on a button over the sky
        onFrame(event) {
            if (!this.aladin || !this.size || event.target.tagName !== 'CANVAS') return false;
            const [x, y] = this.place(event), corners = frameCorners(this.ra, this.dec, ...this.size, this.angle).map(c => this.aladin.world2pix(...c));
            if (corners.some(c => !c)) return false;
            const sides = corners.map(([a, b], i) => { const [c, d] = corners[(i + 1) % 4]; return (c - a) * (y - b) - (d - b) * (x - a) > 0; });
            return sides.every(s => s === sides[0]);
        },

        grab(event) {
            if (event.button || !event.isPrimary || !this.onFrame(event)) return;
            const [x, y] = this.place(event), [a, b] = this.aladin.world2pix(this.ra, this.dec);
            this.held = { pointer: event.pointerId, x: x - a, y: y - b, from: [x, y], at: [x, y] };
            event.currentTarget.setPointerCapture(event.pointerId);
            event.stopPropagation();
            this.scroll(performance.now());
        },

        release() { this.held = null; },

        // Moves the sky while the frame is held near a side of the view
        scroll(before) {
            requestAnimationFrame(() => {
                if (!this.held || !this.$refs.sky) return;
                const now = performance.now(), { clientWidth: width, clientHeight: height } = this.$refs.sky, { at, from } = this.held;
                const [right, down] = [width, height].map((side, i) => {
                    const near = at[i] > from[i] ? EDGE - (side - at[i]) : at[i] < from[i] ? at[i] - EDGE : 0;
                    return (at[i] > from[i] ? Math.max(0, near) : Math.min(0, near)) / EDGE * EDGE_SPEED * Math.min(0.1, (now - before) / 1000);
                });
                if (right || down) {
                    const sky = this.aladin.pix2world(width / 2 + right, height / 2 + down);
                    if (sky && !sky.some(Number.isNaN)) this.aladin.gotoRaDec(...sky);
                    this.follow();
                }
                this.scroll(now);
            });
        },

        // Puts the frame where the pointer holds it
        follow() {
            const { at: [x, y], x: right, y: down } = this.held, sky = this.aladin.pix2world(x - right, y - down);
            if (!sky || sky.some(Number.isNaN)) return;
            this.ra = (sky[0] + 360) % 360;
            this.dec = sky[1];
            this.draw();
        },

        drag(event) {
            if (!this.held) { this.hovered = this.onFrame(event); return; }
            event.stopPropagation();
            if (event.pointerId !== this.held.pointer) return;
            this.held.at = this.place(event);
            this.follow();
        },

        // Aladin Lite would move the sky as well
        onlyFrame(event) { if (this.held) event.stopPropagation(); },

        // The page scrolls, unless zooming is asked for
        onWheel(event) { if (!event.ctrlKey && !event.metaKey) event.stopPropagation(); },

        reset() {
            const { frame, telescope, camera } = this.target;
            this.telescope = telescope || this.gear.telescope || this.gear.telescopes[0];
            this.camera = camera || this.gear.camera || this.gear.cameras[0];
            this.rotation = frame && frame.width < frame.height ? 90 : 0;
            this.columns = this.rows = 1;
            this.name = TargetScheduler.name(this.target);
            this.listId = this.wish?.list_id ?? this.list.id;
            this.miss = null;
            const field = this.target.mosaic && plannerField(this.gear, this.telescope, this.camera);
            if (field && !this.wish) {
                const { miss, ra, dec, ...grid } = mosaicGrid(this.target.mosaic, field);
                Object.assign(this, grid, { miss });
                this.center({ ra, dec });
            } else if (this.wish) {
                const { name, telescope, camera, rotation, columns, rows, overlap, ra, dec } = this.wish;
                Object.assign(this, { name, telescope, camera, rotation, columns, rows, overlap });
                this.center({ ra, dec });
            } else {
                this.center();
            }
        },

        straighten() {
            this.rotation = 0;
            this.columns = this.rows = 1;
            this.overlap = 20;
        },

        center({ ra, dec } = this.home) {
            this.ra = ra;
            this.dec = dec;
            this.look();
            this.draw();
        },

        // The file is for plate solving, and the picture only to look at
        stars(place, picture) {
            const name = this.panels.length > 1 ? `${this.name.trim()} ${place.name}` : this.name.trim();
            return `/api/planner/stars?${new URLSearchParams({ ra: place.ra, dec: place.dec, rotation: place.rotation, camera: this.camera, telescope: this.telescope, name, ...(picture && { picture }) })}`;
        },

        download() { TargetScheduler.download([this.framed], this.framed.name); },

        draw() {
            if (!this.overlay) return;
            // Aladin Lite goes on drawing the line that the pointer was on, also after it was removed
            this.aladin.view.lastHoveredObject = null;
            this.overlay.removeAll();
            this.labels.removeAll();
            for (const panel of this.panels) {
                const corners = frameCorners(panel.ra, panel.dec, ...this.field, panel.rotation);
                this.overlay.add(A.polygon(corners));
                if (!panel.row) this.overlay.add(A.polyline(corners.slice(0, 2), { color: '#5aa5f5', lineWidth: 5 }));
            }
            // Where the panels really are, when the grid can't follow them
            if (this.strays) this.target.mosaic.forEach(p => this.overlay.add(A.polygon(frameCorners(p.ra, p.dec, ...this.field, p.rotation), { color: '#f5b041', lineWidth: 2 })));
            if (this.panels.length > 1) this.labels.addSources(this.panels.map((p, i) => A.source(p.ra, p.dec, { name: String(i + 1) })));
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="Framing">
            <h3 class="text-lg font-bold text-gray-800">Framing</h3>
            <div class="planner-wish">
                <label>Telescope<select v-model="telescope" @change="$emit('rig', { telescope, camera })"><option v-for="name in names.telescopes" :key="name">{{ name }}</option></select></label>
                <label>Camera<select v-model="camera" @change="$emit('rig', { telescope, camera })"><option v-for="name in names.cameras" :key="name">{{ name }}</option></select></label>
                <label>Rotation<span><input v-model.number="rotation" type="number" min="0" max="360" step="any">°
                    <input v-model.number="rotation" type="range" min="0" max="360" step="0.5" aria-label="Rotation"></span></label>
                <label>Panels across<input v-model.number="columns" type="number" min="1" max="6" step="1"></label>
                <label>Panels down<input v-model.number="rows" type="number" min="1" max="6" step="1"></label>
                <label v-if="panels.length > 1">Overlap<span><input v-model.number="overlap" type="number" min="0" max="60" step="5">%</span></label>
                <button type="button" class="dash-button" :disabled="!moved" @click="center()">{{ wish ? 'Back to the saved position' : 'Back to the target' }}</button>
                <button type="button" class="dash-button" title="One panel at 0°" :disabled="rotation === 0 && columns === 1 && rows === 1" @click="straighten">Reset</button>
            </div>
            <div class="planner-sky" :class="{ grab: hovered || held }" @wheel.capture="onWheel" @pointerdown.capture="grab" @pointermove.capture="drag"
                 @pointerup="release" @pointercancel="release" @lostpointercapture="release"
                 @mousedown.capture="onlyFrame" @mousemove.capture="onlyFrame" @touchstart.capture="onlyFrame" @touchmove.capture="onlyFrame">
                <div ref="sky"></div>
                <p v-if="state !== 'ready'" role="status">{{ state === 'failed' ? "The sky survey couldn't be shown. It needs a browser with WebGL 2, and the server needs the internet." : 'Loading the sky survey…' }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3">
                <sky-place :ra="ra" :dec="dec" :rotation="angle"></sky-place>
                <span v-if="field" class="text-sm text-gray-600">Frame {{ sides(field) }}<template v-if="panels.length > 1">, mosaic of {{ panels.length }} panels {{ sides(size) }}</template></span>
                <span v-if="starFields && panels.length === 1" class="planner-stars text-sm text-gray-600">Star field <a :href="stars(panels[0])" download>FITS</a> <a :href="stars(panels[0], true)" target="_blank">View</a></span>
            </div>
            <p v-if="miss !== null" class="text-sm text-gray-600 mt-2">{{ strays ? 'These panels don\\'t form an even grid. The blue-gray one is the closest, up to ' + Math.round(miss) + '′ off. Orange shows where they are in Target Scheduler.' : 'The grid is made from the panels in Target Scheduler. Changes here don\\'t change them there.' }}</p>
            <div v-if="panels.length > 1" class="frame-table-box"><table class="frame-table planner-panels">
                <thead><tr><th scope="col" class="total">Panel</th><th scope="col">Center and rotation</th><th v-if="starFields" scope="col">Star field</th></tr></thead>
                <tbody><tr v-for="panel in panels" :key="panel.name">
                    <th scope="row" class="total">{{ panel.name }}</th><td><sky-place :ra="panel.ra" :dec="panel.dec" :rotation="panel.rotation"></sky-place></td>
                    <td v-if="starFields" class="planner-stars"><a :href="stars(panel)" download :aria-label="'Download the star field of ' + panel.name">FITS</a> <a :href="stars(panel, true)" target="_blank" :aria-label="'View the star field of ' + panel.name">View</a></td>
                </tr></tbody>
            </table></div>
            <div class="planner-wish">
                <label title="N.I.N.A. writes this name in the headers of the frames">Name in N.I.N.A.<input v-model="name" type="text" maxlength="100" autocomplete="off" spellcheck="false"></label>
                <button type="button" class="dash-button" :disabled="!framed || !changed" @click="$emit('save', framed)">{{ !wish ? 'Add to wish list' : changed ? 'Save changes' : 'On your wish list' }}</button>
                <label v-if="lists.length > 1">Wish list<select v-model="listId"><option v-for="each in lists" :key="each.id" :value="each.id">{{ each.name }}</option></select></label>
                <button type="button" class="dash-button" title="A CSV file for the bulk import of targets" :disabled="!framed" @click="download">Export for Target Scheduler</button>
            </div>
            <p class="text-sm text-gray-600 mt-2">Drag the frame to move it, or drag beside it to move the sky. At the side of the view, the sky moves along. Zoom with the buttons, or hold Ctrl and scroll. The thick blue side is the top of the picture. Survey: DSS2, colored by the CDS, Strasbourg.<template v-if="starFields"> Star fields are drawn from a catalog, to plate solve and point the telescope with.</template></p>
        </section>
    `,
};

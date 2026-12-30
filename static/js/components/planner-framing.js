/**
 * The frame of a camera and telescope on the sky survey. The frame stays in the middle, and the sky moves under it.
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

// The corners of a frame in degrees. Its top points to an angle that is counted from north to east
const frameCorners = (ra, dec, width, height, rotation) => {
    const rad = Math.PI / 180, turn = rotation * rad, sin = Math.sin(dec * rad), cos = Math.cos(dec * rad);
    return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([right, up]) => {
        const x = right * width / 120 * rad, y = up * height / 120 * rad;
        const east = y * Math.sin(turn) - x * Math.cos(turn), north = y * Math.cos(turn) + x * Math.sin(turn);
        const across = cos - north * sin;
        return [(ra + Math.atan2(east, across) / rad + 360) % 360, Math.atan2(sin + north * cos, Math.hypot(east, across)) / rad];
    });
};

const PlannerFraming = {
    components: { 'sky-place': SkyPlace },
    props: { target: Object, gear: Object },

    data() {
        return { telescope: '', camera: '', rotation: 0, ra: this.target.ra, dec: this.target.dec, state: 'loading' };
    },

    computed: {
        // In arcminutes
        field() {
            const sensor = this.gear.sensors[this.camera], length = this.gear.focal_lengths[this.telescope];
            return sensor && length ? sensor.map(side => side / length * 3437.747) : null;
        },
        angle() { return typeof this.rotation === 'number' ? (this.rotation % 360 + 360) % 360 : 0; },
        moved() { return Math.abs(this.ra - this.target.ra) > 1e-4 || Math.abs(this.dec - this.target.dec) > 1e-4; },
        link() {
            return 'https://aladin.cds.unistra.fr/AladinLite/?' + new URLSearchParams({
                target: `${this.ra.toFixed(5)} ${this.dec < 0 ? '' : '+'}${this.dec.toFixed(5)}`, fov: this.view().toFixed(2), survey: 'P/DSS2/color' });
        },
    },

    watch: {
        target: { immediate: true, handler() { this.reset(); } },
        field() { this.aladin?.setFoV(this.view()); this.draw(); },
        angle() { this.draw(); },
    },

    async mounted() {
        try {
            const A = await loadAladin();
            if (!this.$refs.sky) return;
            // Not in data(), because Vue would wrap all of it
            this.aladin = A.aladin(this.$refs.sky, {
                survey: 'P/DSS2/color', target: `${this.ra} ${this.dec < 0 ? '' : '+'}${this.dec}`, fov: this.view(), projection: 'TAN', cooFrame: 'ICRS',
                showReticle: false, showProjectionControl: false, showFullscreenControl: false, showCooLocation: false, showFrame: false, log: false,
            });
            this.overlay = A.graphicOverlay({ color: '#c9d6e6', lineWidth: 2, name: 'Frame' });
            this.aladin.addOverlay(this.overlay);
            this.aladin.on('positionChanged', ({ ra, dec, dragging }) => {
                if (dragging === false && !this.moved) return;  // it was put on the target
                this.ra = ra;
                this.dec = dec;
                this.draw();
            });
            // It starts with the size of the window, and learns that of its box later
            this.aladin.on('resizeChanged', () => this.aladin.setFoV(this.view()));
            this.state = 'ready';
            this.draw();
        } catch (error) {
            console.error('Error loading Aladin Lite:', error);
            this.state = 'failed';
        }
    },

    methods: {
        // Degrees across, so that the frame fits at any angle
        view() {
            const box = this.$refs?.sky, wide = box?.clientHeight ? Math.max(1, box.clientWidth / box.clientHeight) : 1.5;
            return Math.min(60, (this.field ? Math.hypot(...this.field) : 90) / 60 * 1.25 * wide);
        },

        reset() {
            const { frame, telescope, camera } = this.target;
            this.telescope = telescope || this.telescope || this.gear.telescope || this.gear.telescopes[0];
            this.camera = camera || this.camera || this.gear.camera || this.gear.cameras[0];
            this.rotation = frame && frame.width < frame.height ? 90 : 0;
            this.center();
        },

        center() {
            this.ra = this.target.ra;
            this.dec = this.target.dec;
            this.aladin?.gotoRaDec(this.ra, this.dec);
            this.aladin?.setFoV(this.view());
            this.draw();
        },

        draw() {
            if (!this.overlay) return;
            this.overlay.removeAll();
            if (!this.field) return;
            const corners = frameCorners(this.ra, this.dec, ...this.field, this.angle);
            this.overlay.add(A.polygon(corners));
            this.overlay.add(A.polyline(corners.slice(0, 2), { color: '#5aa5f5', lineWidth: 5 }));
        },
    },

    template: `
        <section class="bg-white rounded-lg shadow-md p-5 mb-5" aria-label="Framing">
            <h3 class="text-lg font-bold text-gray-800">Framing</h3>
            <div class="planner-wish">
                <label>Telescope<select v-model="telescope"><option v-for="name in gear.telescopes" :key="name">{{ name }}</option></select></label>
                <label>Camera<select v-model="camera"><option v-for="name in gear.cameras" :key="name">{{ name }}</option></select></label>
                <label>Rotation<span><input v-model.number="rotation" type="number" min="0" max="360" step="1">°
                    <input v-model.number="rotation" type="range" min="0" max="360" step="1" aria-label="Rotation"></span></label>
                <button v-if="moved" type="button" class="dash-button" @click="center">Back to the target</button>
            </div>
            <div class="planner-sky">
                <div ref="sky"></div>
                <p v-if="state !== 'ready'" role="status">{{ state === 'failed' ? "The sky survey couldn't be shown. It needs the internet and a browser with WebGL 2." : 'Loading the sky survey…' }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 planner-links">
                <sky-place :ra="ra" :dec="dec" :rotation="angle"></sky-place>
                <span v-if="field" class="text-sm text-gray-600">Frame {{ field.map(side => Math.round(side) + '′').join(' × ') }}</span>
                <a :href="link" class="text-sm" target="_blank" rel="noopener">Open in Aladin</a>
            </div>
            <p class="text-sm text-gray-600 mt-2">Drag the sky to move the frame. The thick blue side is the top of the picture. Survey: DSS2, colored by the CDS, Strasbourg.</p>
        </section>
    `,
};

/**
 * Take a target's light frames that are past a quality limit out of a processing set
 * The limits start as those on the Configuration page. Changing them here doesn't change them there
 */

const QUALITY_LIMITS = [
    ['size', 'Large stars'],
    ['eccentricity', 'Stretched stars'],
    ['signal', 'Weak signal'],
];

const QualityRemoval = {
    props: ['setId', 'busy'],
    emits: ['remove'],

    data: () => ({ QUALITY_LIMITS, show: false, target: null, limits: null, use: {}, fewStars: false, without: [], found: null, checking: false, error: '' }),

    computed: {
        // Why each frame would go: { file ID: reasons }
        reasons() {
            const result = new Map();
            for (const f of this.found || []) {
                if (f.flags.length || (this.fewStars && f.state === 'few stars')) result.set(f.id, f.flags);
            }
            return result;
        },
        rows() {
            return this.target.filters.map(({ filter: name, exposure_breakdown: parts }) => {
                const files = parts.flatMap(p => p.file_ids.map(id => ({ id, seconds: p.exposure })));
                const gone = this.without.includes(name) ? [] : files.filter(f => this.reasons.has(f.id));
                const seconds = (list) => list.reduce((sum, f) => sum + f.seconds, 0);
                return { name, files: files.length, past: files.filter(f => this.reasons.has(f.id)).length, gone, left: files.length - gone.length, secondsLeft: seconds(files) - seconds(gone) };
            });
        },
        affected() { return this.rows.filter(r => r.past); },
        untouched() { return this.rows.filter(r => !r.past); },
        fileIds() { return this.rows.flatMap(r => r.gone.map(f => f.id)); },
        left() { return this.rows.reduce((sum, r) => sum + r.left, 0); },
        secondsLeft() { return this.rows.reduce((sum, r) => sum + r.secondsLeft, 0); },
        count() {
            const by = (test) => (this.found || []).filter(test).length;
            return {
                ...Object.fromEntries(QUALITY_LIMITS.map(([key]) => [key, by(f => f.flags.includes(key))])),
                fewStars: by(f => f.state === 'few stars'),
                unknown: by(f => f.state === 'waiting' || f.state === 'unreadable'),
            };
        },
    },

    watch: {
        limits: { deep: true, handler() { this.checkSoon(); } },
        use: { deep: true, handler() { this.checkSoon(); } },
    },

    template: `
        <div v-if="show" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <form class="bg-white rounded-lg w-full max-w-2xl flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="removal-title" @submit.prevent="remove">
                <h3 id="removal-title" class="text-lg font-bold px-5 py-4 border-b">Remove frames of {{ target.name }} by quality</h3>

                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <h4 class="font-semibold">Remove a frame if it has</h4>
                    <div v-if="limits" class="mt-1">
                        <div class="removal-limit">
                            <label class="add-choice"><input v-model="use.size" type="checkbox">Large stars</label>
                            <span>over <input v-model.number="limits.size" type="number" min="1" max="1000" step="any" required :disabled="!use.size" aria-label="Percent larger than the best quarter"> % and
                                <input v-model.number="limits.size_arcsec" type="number" min="0" max="100" step="any" required :disabled="!use.size" aria-label="Arcseconds larger than the best quarter"> ″ larger *</span>
                            <span class="removal-count" :class="{ none: !use.size || !count.size }">{{ countText('size') }}</span>
                        </div>
                        <div class="removal-limit">
                            <label class="add-choice"><input v-model="use.eccentricity" type="checkbox">Stretched stars</label>
                            <span>eccentricity over <input v-model.number="limits.eccentricity" type="number" min="0.01" max="1" step="any" required :disabled="!use.eccentricity" aria-label="Eccentricity above"></span>
                            <span class="removal-count" :class="{ none: !use.eccentricity || !count.eccentricity }">{{ countText('eccentricity') }}</span>
                        </div>
                        <div class="removal-limit">
                            <label class="add-choice"><input v-model="use.signal" type="checkbox">Weak signal</label>
                            <span>under <input v-model.number="limits.signal" type="number" min="0" max="100" step="any" required :disabled="!use.signal" aria-label="Percent of the best quarter"> % of the best *</span>
                            <span class="removal-count" :class="{ none: !use.signal || !count.signal }">{{ countText('signal') }}</span>
                        </div>
                        <div v-if="count.fewStars" class="removal-limit">
                            <label class="add-choice"><input v-model="fewStars" type="checkbox">Too few stars</label>
                            <span class="text-gray-600">to measure, often clouds</span>
                            <span class="removal-count" :class="{ none: !fewStars }">{{ dashCount(count.fewStars, 'frame') }}</span>
                        </div>
                    </div>
                    <p class="mt-2 text-xs text-gray-600">* Compared with the best quarter of your frames with the same equipment, filter and exposure. Changes here don't change your limits on the Configuration page.</p>
                    <p v-if="error" role="alert" class="mt-3 text-red-700">{{ error }}</p>

                    <div v-if="found" class="mt-5" :style="{ opacity: checking ? 0.5 : 1 }">
                        <table v-if="affected.length" class="removal-table">
                            <thead><tr><th scope="col">From these filters</th><th scope="col">Remove</th><th scope="col">Keep</th><th scope="col">Time left</th></tr></thead>
                            <tbody>
                                <tr v-for="r in affected" :key="r.name" :class="{ off: !r.gone.length }">
                                    <th scope="row"><label class="add-choice"><input type="checkbox" :checked="!without.includes(r.name)" @change="useFilter(r.name, $event.target.checked)">{{ r.name }}</label></th>
                                    <td class="gone">{{ r.gone.length.toLocaleString() }}</td><td>{{ r.left.toLocaleString() }}</td><td>{{ hours(r.secondsLeft) }}</td>
                                </tr>
                            </tbody>
                        </table>
                        <p v-if="untouched.length" class="mt-3 text-gray-600">{{ affected.length ? 'Nothing to remove from' : 'No frames are past these limits in' }} {{ untouched.map(r => r.name).join(', ') }}.</p>
                    </div>
                    <p v-if="count.unknown" class="mt-3 text-gray-600">{{ dashCount(count.unknown, 'frame') }} couldn't be measured, or not yet, and will stay.</p>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <p v-if="found" aria-live="polite"><strong>{{ left.toLocaleString() }} of {{ target.total_files.toLocaleString() }} frames left, {{ hours(secondsLeft) }}</strong>
                        <span class="block text-xs text-gray-600">Your original FITS files stay.</span></p>
                    <div class="flex flex-wrap gap-2 ml-auto">
                        <button type="button" data-dialog-close class="dash-button" @click="close">Cancel</button>
                        <button type="submit" class="dash-button danger" :disabled="!fileIds.length || checking || busy">{{ busy ? 'Removing…' : fileIds.length ? 'Remove ' + dashCount(fileIds.length, 'frame') + '…' : 'Nothing to remove' }}</button>
                    </div>
                </div>
            </form>
        </div>
    `,

    methods: {
        dashCount,
        hours: (seconds) => `${seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ` : ''}${Math.floor(seconds % 3600 / 60)}m`,
        countText(key) { return this.use[key] && this.found ? dashCount(this.count[key], 'frame') : ''; },
        useFilter(name, on) { this.without = this.without.filter(n => n !== name).concat(on ? [] : name); },

        // target: as in the set's details; limits: those that flag frames
        open(target, limits) {
            Object.assign(this, { show: true, target, limits: { ...limits }, use: { size: true, eccentricity: true, signal: true },
                                  fewStars: false, without: [], found: null, error: '' });
        },
        close() {
            clearTimeout(this.timer);
            this.request = (this.request || 0) + 1;  // ignore a reply that is still on its way
            this.show = false;
        },

        checkSoon() {
            this.checking = true;
            clearTimeout(this.timer);
            this.timer = setTimeout(this.check, this.found ? 400 : 0);
        },
        async check() {
            const request = this.request = (this.request || 0) + 1, { size, size_arcsec, eccentricity, signal } = this.limits;
            try {
                const { data } = await ApiService.quality.check(this.setId, this.target.name, {
                    size: this.use.size ? size : null, size_arcsec: this.use.size ? size_arcsec : null,
                    eccentricity: this.use.eccentricity ? eccentricity : null, signal: this.use.signal ? signal : null });
                if (request !== this.request) return;
                Object.assign(this, { found: data, checking: false, error: '' });
            } catch (error) {
                // The frames shown don't fit these limits, so nothing can be removed until they are right
                if (request === this.request) this.error = error.response?.status === 422 ? 'Fill in the ticked limits.' : 'The frames could not be checked.';
            }
        },

        remove() { if (this.fileIds.length && !this.checking) this.$emit('remove', this.fileIds); },
    },

    beforeUnmount() { clearTimeout(this.timer); },
};

window.QualityRemoval = QualityRemoval;

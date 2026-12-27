/**
 * Calibration Scoring Modal Component
 *
 * Runs the calibration scoring analysis for a processing session and displays:
 *   - One row per group of lights, with the match for darks, flats and bias;
 *     open a row for the details. Groups with problems come first
 *   - Markdown report (downloadable)
 *   - JSON download for FITS header script
 */

const CalibrationScoringModal = {
    template: `
        <div v-if="show" data-dialog class="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center p-4" style="z-index: 300;">
            <div class="bg-white rounded-lg w-full max-w-6xl flex flex-col" style="max-height: 92vh;">

                <!-- Header -->
                <div class="relative text-white p-4 rounded-t-lg flex-shrink-0" style="background: linear-gradient(135deg, #1e3a5f 0%, #2d5986 100%); min-height: 72px;">
                    <starfield-background :num-stars="25" :min-size="0.3" :max-size="0.6"></starfield-background>
                    <div class="relative z-10 flex justify-between items-center">
                        <div>
                            <h2 class="text-xl font-bold">📊 Calibration Scoring</h2>
                            <p v-if="sessionName" class="text-sm text-blue-200 mt-1">{{ sessionName }}</p>
                        </div>
                        <div class="flex items-center space-x-3">
                            <!-- Download buttons (shown after results load) -->
                            <template v-if="matchData && !loading">
                                <button @click="downloadJson"
                                        class="px-3 py-1.5 bg-white bg-opacity-20 hover:bg-opacity-30 text-white text-sm rounded border border-white border-opacity-40 transition">
                                    ⬇ JSON
                                </button>
                                <button @click="downloadMarkdown"
                                        class="px-3 py-1.5 bg-white bg-opacity-20 hover:bg-opacity-30 text-white text-sm rounded border border-white border-opacity-40 transition">
                                    ⬇ Report
                                </button>
                            </template>
                            <button data-dialog-close aria-label="Close" @click="close" class="text-white hover:text-gray-200 ml-2">
                                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>

                <!-- Body -->
                <div class="flex-1 overflow-y-auto p-6">

                    <!-- Loading -->
                    <div v-if="loading" class="flex flex-col items-center justify-center py-16 text-gray-500">
                        <div class="inline-block animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mb-4"></div>
                        <p class="text-lg">Running calibration scoring…</p>
                        <p class="text-sm mt-1 text-gray-400">Analysing FITS metadata for all frame groups</p>
                    </div>

                    <!-- Error -->
                    <div v-else-if="error" class="bg-red-50 border border-red-200 rounded-lg p-6 text-center">
                        <div class="text-4xl mb-3">❌</div>
                        <p class="text-red-700 font-semibold">Scoring failed</p>
                        <p class="text-red-600 text-sm mt-2">{{ error }}</p>
                    </div>

                    <!-- Results -->
                    <div v-else-if="matchData">

                        <!-- Nothing to score -->
                        <div v-if="!groups.length || !hasCalibration" class="text-center py-10">
                            <p class="text-lg font-semibold text-gray-800">{{ groups.length ? 'This session has no calibration frames yet' : 'This session has no lights to score' }}</p>
                            <p v-if="groups.length" class="text-gray-600 mt-2 mb-4">
                                Its {{ lightCount }} lights are in {{ groups.length }} {{ groups.length === 1 ? 'group' : 'groups' }} of the same camera, filter and exposure. Add darks, flats and bias, then score them here.
                            </p>
                            <button v-if="groups.length" type="button" class="dash-button primary" @click="findCalibration">Find Calibration</button>
                        </div>

                        <template v-else>
                            <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                                <div>
                                    <p class="text-lg font-semibold text-gray-900">{{ goodCount === groups.length ? 'All lights are fully matched' : goodCount + ' of ' + groups.length + ' groups of lights are fully matched' }}</p>
                                    <p v-if="problems" class="text-sm text-gray-600">{{ problems }}</p>
                                </div>
                                <button v-if="anyMissing" type="button" class="dash-button small" @click="findCalibration">Find Calibration</button>
                            </div>

                            <div v-for="group in groups" :key="group.index" class="border border-gray-200 rounded-lg mb-2 overflow-hidden">
                                <button type="button" class="w-full flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-left hover:bg-gray-50"
                                        :aria-expanded="!!open[group.index]" @click="open[group.index] = !open[group.index]">
                                    <span>
                                        <strong>{{ group.light_key.filter || 'No filter' }} · {{ group.light_key.exposure }} s</strong>
                                        <span class="block text-sm text-gray-600">{{ group.light_count }} lights · {{ group.light_key.camera }}</span>
                                    </span>
                                    <span class="flex flex-wrap items-center gap-2">
                                        <span v-for="c in group.checks" :key="c.type" class="dash-pill" :class="c.status.class">{{ c.label }}: {{ c.status.label }}</span>
                                        <span aria-hidden="true" class="text-gray-500">{{ open[group.index] ? '▾' : '▸' }}</span>
                                    </span>
                                </button>
                                <div v-if="open[group.index]" class="px-4 py-3 bg-gray-50 border-t border-gray-200 text-sm">
                                    <p class="text-gray-600 mb-3">
                                        Gain {{ group.light_key.gain ?? 'not recorded' }}, offset {{ group.light_key.offset ?? 'not recorded' }}, binning {{ group.light_key.binning_x }}×{{ group.light_key.binning_y }}.
                                        Taken {{ (group.obs_dates || []).map(d => dashDate(d)).join('; ') }}.
                                    </p>
                                    <div v-for="c in group.checks" :key="c.type" class="mb-2">
                                        <strong>{{ c.label }}</strong>
                                        <template v-if="c.best">: {{ c.best.count }} frames from {{ (c.best.obs_dates || []).slice(0, 2).map(d => dashDate(d)).join('; ') || 'an unknown date' }}, score {{ c.best.score.toFixed(0) }}</template>
                                        <template v-else>: none in this session</template>
                                        <ul v-if="c.issues.length" class="list-disc list-inside text-gray-700">
                                            <li v-for="issue in c.issues" :key="issue">{{ issue }}</li>
                                        </ul>
                                    </div>
                                </div>
                            </div>
                        </template>

                    </div>
                </div>

                <!-- Footer -->
                <div class="flex-shrink-0 px-6 py-3 bg-gray-50 border-t border-gray-200 rounded-b-lg flex justify-between items-center gap-3">
                    <span v-if="savedNote" class="text-xs text-green-600 break-all">{{ savedNote }}</span>
                    <span v-else class="text-xs text-gray-400">
                        Files saved to Session_Notes when scoring completes.
                    </span>
                    <button @click="close" class="px-4 py-2 bg-gray-200 hover:bg-gray-300 text-gray-700 rounded text-sm transition">Close</button>
                </div>

            </div>
        </div>
    `,

    data() {
        return {
            show:           false,
            loading:        false,
            error:          null,
            sessionId:      null,
            sessionName:    null,
            matchData:      null,
            markdownText:   '',
            jsonFilename:   '',
            mdFilename:     '',
            open:           {},
            savedNote:      '',
        };
    },

    components: {
        'starfield-background': StarfieldBackground
    },

    computed: {
        groups() {
            const names = { dark: 'Darks', flat: 'Flats', bias: 'Bias' };
            return (this.matchData?.light_group_matches || []).map((group, index) => ({
                ...group,
                index,
                checks: Object.entries(names).map(([type, label]) => {
                    const best = group['best_' + type];
                    return { type, label, best, status: this.status(best), issues: this.issues(best) };
                }),
            })).sort((a, b) => this.severity(b) - this.severity(a) || a.index - b.index);
        },
        hasCalibration() {
            return this.groups.some(g => g.checks.some(c => c.best));
        },
        anyMissing() {
            return this.groups.some(g => g.checks.some(c => !c.best));
        },
        lightCount() {
            return this.groups.reduce((sum, g) => sum + g.light_count, 0);
        },
        goodCount() {
            return this.groups.filter(g => this.severity(g) === 0).length;
        },
        // Such as "Darks: 2 missing. Flats: 1 mismatch, 3 not sure."
        problems() {
            return ['dark', 'flat', 'bias'].map(type => {
                const checks = this.groups.map(g => g.checks.find(c => c.type === type));
                const counts = {};
                checks.filter(c => c.status.severity).forEach(c => { counts[c.status.label] = (counts[c.status.label] || 0) + 1; });
                const parts = Object.entries(counts).map(([label, count]) => `${count} ${label.toLowerCase()}`);
                return parts.length ? `${checks[0].label}: ${parts.join(', ')}.` : '';
            }).filter(Boolean).join(' ');
        },
    },

    methods: {
        dashDate,

        async runScoring(sessionId, sessionName) {
            this.show        = true;
            this.loading     = true;
            this.error       = null;
            this.matchData   = null;
            this.markdownText = '';
            this.sessionId   = sessionId;
            this.sessionName = sessionName || sessionId;
            this.savedNote   = '';
            this.open        = {};

            try {
                const response = await fetch(`/api/processing-sessions/${sessionId}/calibration-scoring`);
                if (!response.ok) {
                    const err = await response.json().catch(() => ({}));
                    throw new Error(err.detail || `HTTP ${response.status}`);
                }
                const data = await response.json();
                this.matchData    = data.match_data;
                this.markdownText = data.markdown;
                this.jsonFilename = data.json_filename;
                this.mdFilename   = data.md_filename;
                this.savedNote    = `Saved: ${data.json_filename}, ${data.md_filename}`;
            } catch (err) {
                this.error = err.message || 'Unknown error';
            } finally {
                this.loading = false;
            }
        },

        close() {
            this.show = false;
        },

        // ---- status helpers ----

        status(best) {
            const flags = best?.flags || [];
            if (!best) return { label: 'Missing', severity: 4, class: 'bg-red-100 text-red-800' };
            if (flags.some(f => f.startsWith('DISQUALIFIED'))) return { label: 'Unusable', severity: 3, class: 'bg-red-100 text-red-800' };
            if (flags.some(f => f.startsWith('MISMATCH'))) return { label: 'Mismatch', severity: 2, class: 'bg-yellow-100 text-yellow-800' };
            // A setting that neither side recorded says nothing about the match
            if (flags.some(f => f.startsWith('UNKNOWN[one]'))) return { label: 'Not sure', severity: 1, class: 'bg-blue-100 text-blue-800' };
            return { label: 'Good', severity: 0, class: 'bg-green-100 text-green-800' };
        },

        severity(group) {
            return Math.max(...group.checks.map(c => c.status.severity));
        },

        // The flags from match_calibrations.py, in words
        issues(best) {
            return (best?.flags || []).filter(f => /^(DISQUALIFIED|MISMATCH|UNKNOWN)/.test(f)).map(flag => {
                const field = flag.replace(/^[^:]*: /, '').split(' ')[0].replace(/_/g, ' ');
                const values = flag.match(/need (.+), have (.+)\)$/);
                return values ? `The lights need ${field} ${values[1]}, these have ${values[2]}` : `The ${field} is not recorded ${flag.startsWith('UNKNOWN[one]') ? 'on one side' : 'for either'}, so it can't be compared`;
            });
        },

        findCalibration() {
            this.close();
            this.$root.findCalibrationFiles(this.sessionId, this.sessionName);
        },

        // ---- downloads ----

        downloadJson() {
            if (!this.matchData) return;
            const blob = new Blob([JSON.stringify(this.matchData, null, 2)], { type: 'application/json' });
            this._download(blob, this.jsonFilename || `${this.sessionId}_calibration_scoring.json`);
        },

        downloadMarkdown() {
            if (!this.markdownText) return;
            const blob = new Blob([this.markdownText], { type: 'text/markdown' });
            this._download(blob, this.mdFilename || `${this.sessionId}_calibration_scoring.md`);
        },

        _download(blob, filename) {
            const url = URL.createObjectURL(blob);
            const a   = document.createElement('a');
            a.href     = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
        },
    },
};

window.CalibrationScoringModal = CalibrationScoringModal;

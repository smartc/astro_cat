/**
 * Calibration Modal Component
 * Finds the calibration sets that fit a processing session, and adds the ones you tick
 */

const CALIBRATION_TYPES = { darks: 'Darks', flats: 'Flats', bias: 'Bias' };

const CalibrationModalComponent = {
    template: `
        <div v-if="show" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <div class="bg-white rounded-lg w-full max-w-4xl flex flex-col" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="calibration-title">
                <div class="flex justify-between items-start gap-3 px-5 py-4 border-b">
                    <div>
                        <h3 id="calibration-title" class="text-lg font-bold">Find Calibration</h3>
                        <p class="text-sm text-gray-600">{{ sessionName }}</p>
                    </div>
                    <button type="button" data-dialog-close aria-label="Close" @click="close" class="text-gray-500 hover:text-gray-800 text-2xl leading-none">&times;</button>
                </div>

                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <div v-if="loading" class="text-center py-8">
                        <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                        <p class="mt-2 text-gray-600">Finding calibration sets…</p>
                    </div>

                    <p v-else-if="!types.length" class="text-center text-gray-600 py-8">
                        {{ existing ? 'No other calibration sets fit this session.' : 'No calibration sets fit this session.' }}
                        Darks need the same camera and exposure, flats the same camera, telescope and filter within 90 days, and bias the same camera.
                    </p>

                    <template v-else>
                        <p class="text-sm text-gray-600 mb-4">
                            {{ suggestedCount ? 'The closest set for each exposure, filter and night is ticked.' : 'This session has calibration for everything. You can still add other sets.' }}
                            <template v-if="existing">Already in the session: {{ existing }}.</template>
                        </p>

                        <section v-for="type in types" :key="type.key" class="mb-5">
                            <div class="flex items-center justify-between gap-3 mb-2">
                                <label class="flex items-center gap-2 text-base font-semibold" :class="{ 'cursor-pointer': type.suggested.length }">
                                    <input v-if="type.suggested.length" type="checkbox" class="w-5 h-5" :checked="state(type.suggested) === 'all'"
                                           :indeterminate="state(type.suggested) === 'some'" @change="tick(type.suggested, $event.target.checked)">
                                    {{ type.label }}
                                </label>
                                <span class="text-sm text-gray-600">{{ countFiles(type.sets.filter(isTicked)) }} files ticked</span>
                            </div>

                            <div v-for="group in type.groups" :key="group.key" class="border border-gray-200 rounded-lg mb-2 overflow-hidden">
                                <button type="button" class="w-full flex items-center justify-between gap-3 px-3 py-2 bg-gray-50 hover:bg-gray-100 text-left text-sm"
                                        :aria-expanded="isOpen(group)" @click="open[group.key] = !isOpen(group)">
                                    <span><strong>{{ group.title }}</strong> <span class="text-gray-600">{{ group.rig }}</span>
                                        <!-- Nothing is suggested when the session already has a set for this -->
                                        <span v-if="!group.sets.some(s => s.suggested)" class="dash-pill bg-green-100 text-green-800 ml-1">Already covered</span></span>
                                    <span class="flex items-center gap-2 text-gray-600 whitespace-nowrap">
                                        {{ group.sets.filter(isTicked).length }} of {{ group.sets.length }} {{ group.sets.length === 1 ? 'set' : 'sets' }}
                                        <span aria-hidden="true">{{ isOpen(group) ? '▾' : '▸' }}</span>
                                    </span>
                                </button>
                                <div v-if="isOpen(group)">
                                    <label v-for="set in shownSets(group)" :key="set.key" class="flex items-start gap-3 px-3 py-2 border-t border-gray-100 cursor-pointer hover:bg-blue-50 text-sm">
                                        <input type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="isTicked(set)" @change="tick([set], $event.target.checked)">
                                        <span class="flex-1" style="min-width: 0">
                                            <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                                                <strong>{{ dashDate(set.capture_date) }}</strong>
                                                <span>{{ set.file_count }} files</span>
                                                <span v-if="set.gains && set.gains.length">gain {{ set.gains.join(', ') }}</span>
                                                <span class="dash-pill" :class="age(set, type.key).class">{{ age(set, type.key).text }}</span>
                                            </span>
                                            <span v-if="type.key === 'flats' && set.matched_light_dates" class="block text-gray-600">For {{ nights(set.matched_light_dates) }}</span>
                                            <span class="block text-xs text-gray-500 font-mono break-all">{{ set.capture_session_id }}</span>
                                        </span>
                                    </label>
                                    <button v-if="hiddenSets(group)" type="button" class="w-full px-3 py-2 border-t border-gray-100 text-left text-sm text-blue-700 hover:bg-gray-50"
                                            @click="all[group.key] = true">Show {{ hiddenSets(group) }} other {{ hiddenSets(group) === 1 ? 'set' : 'sets' }}</button>
                                </div>
                            </div>
                        </section>
                    </template>
                </div>

                <div class="flex flex-wrap justify-between items-center gap-3 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <span class="text-sm text-gray-700" aria-live="polite">{{ types.length ? tickedIds.length + ' files to add' : '' }}</span>
                    <span class="flex gap-2">
                        <button type="button" class="dash-button" @click="close">{{ types.length ? 'Cancel' : 'Close' }}</button>
                        <button v-if="types.length" type="button" class="dash-button primary" :disabled="!tickedIds.length || adding" @click="add">{{ adding ? 'Adding…' : 'Add' }}</button>
                    </span>
                </div>
            </div>
        </div>
    `,

    data() {
        return {
            show: false,
            loading: false,
            adding: false,
            request: 0,
            sessionId: null,
            sessionName: '',
            matches: {},
            ticked: {},  // set key -> true
            open: {},    // group key -> true or false, once clicked
            all: {},     // group key -> true when the other sets are shown
        };
    },

    computed: {
        types() {
            return Object.entries(CALIBRATION_TYPES).map(([key, label]) => {
                const groups = {};
                for (const match of this.matches[key] || []) {
                    const title = key === 'darks' ? `${match.exposure_times.join(', ')} s` : key === 'flats' ? match.filters.join(', ') : match.camera;
                    const rig = key === 'darks' ? match.camera : key === 'flats' ? [match.camera, match.telescope].filter(Boolean).join(' · ') : '';
                    const groupKey = [key, title, rig].join('|');
                    const group = groups[groupKey] ||= { key: groupKey, title, rig, sets: [] };
                    group.sets.push({ ...match, key: [groupKey, match.capture_session_id, match.capture_date].join('|') });
                }
                const sets = Object.values(groups).flatMap(g => g.sets);
                return { key, label, groups: Object.values(groups), sets, suggested: sets.filter(s => s.suggested) };
            }).filter(type => type.sets.length);
        },

        suggestedCount() {
            return this.types.reduce((sum, type) => sum + type.suggested.length, 0);
        },

        // A set can serve more than one group; each file is sent once
        tickedIds() {
            return [...new Set(this.types.flatMap(t => t.sets).filter(this.isTicked).flatMap(s => s.file_ids))];
        },

        existing() {
            const has = this.matches.already_has || {};
            return Object.keys(CALIBRATION_TYPES).filter(key => has[key]).map(key => CALIBRATION_TYPES[key].toLowerCase()).join(', ');
        },
    },

    methods: {
        dashDate,

        async findCalibrationFiles(sessionId, sessionName = '') {
            const request = ++this.request;
            Object.assign(this, { show: true, loading: true, adding: false, sessionId, sessionName, matches: {}, ticked: {}, open: {}, all: {} });
            try {
                const { data } = await ApiService.processingSessions.getCalibrationMatches(sessionId);
                if (request !== this.request) return;
                this.matches = data;
                this.tick(this.types.flatMap(t => t.suggested), true);
            } catch (error) {
                if (request !== this.request) return;
                console.error('Error finding calibration files:', error);
                this.close();
                alert(`Failed to find calibration files: ${error.response?.data?.detail || error.message}`);
            } finally {
                if (request === this.request) this.loading = false;
            }
        },

        async add() {
            const count = this.tickedIds.length;
            this.adding = true;
            try {
                await ApiService.processingSessions.addFiles(this.sessionId, this.tickedIds);
                this.close();
                alert(`Added ${count} calibration files to the session.`);
                await this.$root.loadProcessingSessions();
                await window.refreshStats();
            } catch (error) {
                console.error('Error adding calibration files:', error);
                alert(`Failed to add calibration files: ${error.response?.data?.detail || error.message}`);
            } finally {
                this.adding = false;
            }
        },

        close() {
            this.request++;  // ignore a reply that is still on its way
            this.show = false;
        },

        isTicked(set) {
            return !!this.ticked[set.key];
        },

        tick(sets, on) {
            sets.forEach(set => { this.ticked[set.key] = on; });
        },

        state(sets) {
            const count = sets.filter(this.isTicked).length;
            return !count ? 'none' : count === sets.length ? 'all' : 'some';
        },

        countFiles(sets) {
            return new Set(sets.flatMap(s => s.file_ids)).size;
        },

        // A long list starts closed
        isOpen(group) {
            return this.open[group.key] ?? this.types.reduce((sum, t) => sum + t.groups.length, 0) <= 8;
        },

        // Sets that aren't suggested stay behind a button, unless there is nothing else or one is ticked
        shownSets(group) {
            if (this.all[group.key] || !group.sets.some(s => s.suggested)) return group.sets;
            return group.sets.filter(s => s.suggested || this.isTicked(s));
        },

        hiddenSets(group) {
            return group.sets.length - this.shownSets(group).length;
        },

        nights(dates) {
            return dates.length > 3 ? `${dates.length} nights, ${dashDate(dates[0])} to ${dashDate(dates[dates.length - 1])}` : dates.map(d => dashDate(d)).join(', ');
        },

        age({ days_from_lights: days }, type) {
            if (days === null || days === undefined) return { text: 'Age unknown', class: 'bg-gray-100 text-gray-800' };
            const limits = type === 'flats' ? [30, 60] : [7, 30];
            return {
                text: days === 0 ? 'Same night' : days === 1 ? '1 day apart' : `${days} days apart`,
                class: days <= limits[0] ? 'bg-green-100 text-green-800' : days <= limits[1] ? 'bg-yellow-100 text-yellow-800' : 'bg-orange-100 text-orange-800',
            };
        },
    }
};

window.CalibrationModalComponent = CalibrationModalComponent;

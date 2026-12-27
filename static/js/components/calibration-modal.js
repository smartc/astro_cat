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
                        No calibration sets fit this session.
                        Darks need the same camera and exposure, flats the same camera, telescope and filter within 90 days, and bias the same camera.
                    </p>

                    <template v-else>
                        <p class="text-sm text-gray-600 mb-4">
                            {{ needed ? 'The best sets are ticked.' : 'This session already has the best sets.' }}
                            Each imaging session gets its own flats when it has them, otherwise the closest within 90 days.
                        </p>

                        <section v-for="type in types" :key="type.key" class="mb-5">
                            <div class="flex items-center justify-between gap-3 mb-2 pl-3">
                                <label class="flex items-center gap-3 text-base font-semibold" :class="{ 'cursor-pointer': !locked(shown(type)) }">
                                    <input type="checkbox" class="w-5 h-5" :checked="state(shown(type)) === 'all'" :indeterminate="state(shown(type)) === 'some'"
                                           :disabled="locked(shown(type))" @change="tick(shown(type), $event.target.checked)">
                                    {{ type.label }}
                                </label>
                                <span class="text-sm text-gray-600">{{ countNew(type.sets) }} files to add</span>
                            </div>

                            <div v-for="group in type.groups" :key="group.key" class="border border-gray-200 rounded-lg mb-2 overflow-hidden">
                                <div class="flex items-center gap-3 px-3 bg-gray-50 text-sm">
                                    <input v-if="group.sets.length" type="checkbox" class="w-5 h-5 flex-shrink-0" :aria-label="'Select all ' + group.title + ' ' + group.rig"
                                           :checked="state(shownSets(group)) === 'all'" :indeterminate="state(shownSets(group)) === 'some'"
                                           :disabled="locked(shownSets(group))" @change="tick(shownSets(group), $event.target.checked)">
                                    <button type="button" class="flex-1 flex items-center justify-between gap-3 py-2 text-left" style="min-width: 0" :aria-expanded="isOpen(group)" @click="open[group.key] = !isOpen(group)">
                                        <span style="min-width: 0"><strong>{{ group.title }}</strong> <span class="text-gray-600 break-words">{{ group.rig }}</span>
                                            <span v-if="group.missing.length" class="dash-pill bg-red-100 text-red-800 ml-1">{{ group.missing.length }} without flats</span></span>
                                        <span class="flex items-center gap-2 text-gray-600 whitespace-nowrap">
                                            {{ type.key === 'flats' ? group.lights.length + (group.lights.length === 1 ? ' session' : ' sessions') : group.sets.filter(isTicked).length + ' of ' + group.sets.length + (group.sets.length === 1 ? ' set' : ' sets') }}
                                            <span aria-hidden="true">{{ isOpen(group) ? '▾' : '▸' }}</span>
                                        </span>
                                    </button>
                                </div>
                                <div v-if="isOpen(group)">
                                    <!-- Flats: a row for each imaging session. Those sharing a set are ticked together -->
                                    <component :is="light.set ? 'label' : 'div'" v-for="light in group.lights" :key="light.imaging_session_id + light.date"
                                               class="flex items-start gap-3 px-3 py-2 border-t border-gray-100 text-sm" :class="{ 'cursor-pointer hover:bg-blue-50': light.set && !inSession(light.set) }">
                                        <input v-if="light.set" type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="isTicked(light.set)" :disabled="inSession(light.set)" @change="tick([light.set], $event.target.checked)">
                                        <span v-else class="w-5 flex-shrink-0 text-center text-red-800 font-bold" aria-hidden="true">!</span>
                                        <span class="flex-1 grid sm:grid-cols-2 gap-x-4 gap-y-1" style="min-width: 0">
                                            <span>
                                                <strong>{{ dashDate(light.date) }}</strong> · {{ light.lights }} {{ light.lights === 1 ? 'light' : 'lights' }}
                                                <span class="block text-xs text-gray-500 font-mono break-all">{{ light.imaging_session_id }}</span>
                                            </span>
                                            <span v-if="light.set" class="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                <span v-if="light.imaging_session_id === light.set.capture_session_id" class="dash-pill bg-green-100 text-green-800">Its own flats</span>
                                                <template v-else>
                                                    <span>Flats from {{ dashDate(light.set.capture_date) }}</span>
                                                    <span class="dash-pill" :class="age(light.days, type.key).class">{{ age(light.days, type.key).text }}</span>
                                                </template>
                                                <span class="text-gray-600">{{ light.set.file_count }} files</span>
                                                <span v-if="inSession(light.set)" class="dash-pill bg-blue-100 text-blue-800">In this session</span>
                                                <span v-else-if="light.set.file_ids.length < light.set.file_count" class="text-gray-600">{{ light.set.file_ids.length }} not in this session yet</span>
                                            </span>
                                            <span v-else class="text-red-800">No flats within 90 days</span>
                                        </span>
                                    </component>

                                    <!-- Darks and bias: a row for each set -->
                                    <label v-for="set in type.key === 'flats' ? [] : shownSets(group)" :key="set.key" class="flex items-start gap-3 px-3 py-2 border-t border-gray-100 text-sm"
                                           :class="{ 'cursor-pointer hover:bg-blue-50': !inSession(set) }">
                                        <input type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="isTicked(set)" :disabled="inSession(set)" @change="tick([set], $event.target.checked)">
                                        <span class="flex-1" style="min-width: 0">
                                            <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                                                <strong>{{ dashDate(set.capture_date) }}</strong>
                                                <span>{{ set.file_count }} files</span>
                                                <span v-if="set.gains.length">gain {{ set.gains.join(', ') }}</span>
                                                <span v-if="wrongGain(set)" class="dash-pill bg-yellow-100 text-yellow-800">Lights use gain {{ set.light_gains.join(', ') }}</span>
                                                <span v-if="inSession(set)" class="dash-pill bg-blue-100 text-blue-800">In this session</span>
                                                <span v-else-if="set.file_ids.length < set.file_count">{{ set.file_ids.length }} not in this session yet</span>
                                                <span class="dash-pill" :class="age(set.days_from_lights, type.key).class">{{ age(set.days_from_lights, type.key).text }}</span>
                                            </span>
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
                const group = (title, rig) => groups[`${key}|${title}|${rig}`] ||= { key: `${key}|${title}|${rig}`, title, rig, sets: [], missing: [] };
                const rigOf = (m) => [m.camera, m.telescope].filter(Boolean).join(' · ');
                for (const match of this.matches[key] || []) {
                    const g = key === 'darks' ? group(`${match.exposure_times.join(', ')} s`, match.camera)
                        : key === 'flats' ? group(match.filters.join(', '), rigOf(match)) : group(match.camera, '');
                    g.sets.push({ ...match, key: [g.key, match.capture_session_id, match.capture_date].join('|') });
                }
                // Flats are listed by the imaging sessions they are for
                if (key === 'flats') (this.matches.flats_missing || []).forEach(light => group(light.filter, rigOf(light)).missing.push(light));
                for (const g of Object.values(groups)) {
                    g.lights = [...g.sets.flatMap(set => (set.used_by || []).map(light => ({ ...light, set }))), ...g.missing]
                        .sort((a, b) => (a.date + a.imaging_session_id).localeCompare(b.date + b.imaging_session_id));
                }
                return { key, label, groups: Object.values(groups), sets: Object.values(groups).flatMap(g => g.sets) };
            }).filter(type => type.groups.length);
        },

        needed() {
            return this.types.some(type => type.sets.some(s => s.suggested) || type.groups.some(g => g.missing.length));
        },

        tickedIds() {
            return [...new Set(this.types.flatMap(t => t.sets).filter(this.isTicked).flatMap(s => s.file_ids))];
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
                this.tick(this.types.flatMap(t => t.sets).filter(s => s.suggested), true);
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

        // Nothing left to add; shown as ticked, and can't be changed here
        inSession(set) {
            return !set.file_ids.length;
        },

        isTicked(set) {
            return this.inSession(set) || !!this.ticked[set.key];
        },

        wrongGain({ gains, light_gains: needed }) {
            return !!(needed && needed.length && gains.length) && !gains.some(g => needed.includes(g));
        },

        locked(sets) {
            return sets.every(this.inSession);
        },

        tick(sets, on) {
            sets.forEach(set => { this.ticked[set.key] = on; });
        },

        state(sets) {
            const count = sets.filter(this.isTicked).length;
            return !count ? 'none' : count === sets.length ? 'all' : 'some';
        },

        countNew(sets) {
            return new Set(sets.filter(this.isTicked).flatMap(s => s.file_ids)).size;
        },

        // A long list starts closed
        isOpen(group) {
            return this.open[group.key] ?? this.types.reduce((sum, t) => sum + t.groups.length, 0) <= 8;
        },

        // Sets that are neither needed nor ticked stay behind a button. Select all covers the ones shown
        shownSets(group) {
            return this.all[group.key] ? group.sets : group.sets.filter(s => s.suggested || this.isTicked(s));
        },

        shown(type) {
            return type.groups.flatMap(this.shownSets);
        },

        hiddenSets(group) {
            return group.sets.length - this.shownSets(group).length;
        },

        age(days, type) {
            if (days === null || days === undefined) return { text: 'Age unknown', class: 'bg-gray-100 text-gray-800' };
            const [near, far] = type === 'flats' ? [30, 60] : [7, 30];
            return {
                text: days === 0 ? 'Same night' : days === 1 ? '1 day apart' : `${days} days apart`,
                class: days <= near ? 'bg-green-100 text-green-800' : days <= far ? 'bg-yellow-100 text-yellow-800' : 'bg-orange-100 text-orange-800',
            };
        },
    }
};

window.CalibrationModalComponent = CalibrationModalComponent;

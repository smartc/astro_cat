/**
 * Calibration Modal Component
 * Finds the calibration sets that fit a processing set, and adds the ones you tick
 */

const degrees = (angle) => `${Math.round(angle * 10) / 10}°`;

// Gains and offsets are [gain, offset], with null for what isn't recorded, which fits any other
const sameSetting = (a, b) => a === null || b === null || a === b;
const settingsFit = (a, b) => a.every((value, i) => sameSetting(value, b[i]));
const settingsText = (settings) => ['gain', 'offset'].map((name, i) => settings[i] === null ? '' : `${name} ${settings[i]}`).filter(Boolean).join(', ');

const CALIBRATION_TYPES = { darks: 'Darks', flats: 'Flats', bias: 'Bias' };

// The flats chosen for some lights, or that could be
const FlatSet = {
    props: ['light', 'option', 'set', 'age'],
    template: `
        <span v-if="light.imaging_session_id === set.imaging_session_id && light.date === set.date" class="dash-pill bg-green-100 text-green-800">Its own flats</span>
        <template v-else>
            <span>Flats from {{ dashDate(set.date) }}</span>
            <span class="dash-pill" :class="age(option.days, 'flats').class">{{ age(option.days, 'flats').text }}</span>
        </template>
        <span class="text-gray-600">{{ set.file_count }} files</span>
        <span v-if="set.angle !== null" class="text-gray-600">angle {{ degrees(set.angle) }}</span>
        <span v-if="set.gain !== null" class="text-gray-600">gain {{ set.gain }}</span>
        <span v-if="option.gain_mismatch" class="dash-pill bg-yellow-100 text-yellow-800">Mismatched gain</span>
        <span v-if="option.angle_mismatch" class="dash-pill bg-yellow-100 text-yellow-800">Mismatched angle</span>
        <span v-if="!set.file_ids.length" class="dash-pill bg-blue-100 text-blue-800">In this set</span>
        <span v-else-if="set.file_ids.length < set.file_count" class="text-gray-600">{{ set.file_ids.length }} not in this set yet</span>
    `,
    methods: { dashDate, degrees },
};

const CalibrationModalComponent = {
    components: { 'flat-set': FlatSet },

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
                        No calibration frames fit this processing set.
                        Darks need the same camera, exposure, gain and offset, flats the same camera, telescope, filter and gain within 90 days, and bias the same camera, gain and offset.
                    </p>

                    <template v-else>
                        <p class="text-sm text-gray-600 mb-4">
                            {{ needed ? 'The best sets are ticked.' : 'This set already has the best sets.' }}
                            Each imaging session gets its own flats when it has them, otherwise the closest within 90 days. Recent flats at the same camera angle come before any at a different angle. Flats with another gain, and darks or bias with another gain or offset, are never ticked for you.
                        </p>
                        <p v-for="mixed in mixed" :key="mixed.camera + mixed.name" class="text-sm bg-yellow-50 border border-yellow-200 rounded p-3 mb-4">
                            {{ mixed.camera }} frames with {{ mixed.name }} {{ mixed.values.join(' and ') }} will be in this set. In WBPP, add <strong>{{ mixed.name.toUpperCase() }}</strong> as a grouping keyword with Pre ticked, or it can mix their darks and bias.<template v-if="mixed.lights"> Tick Post as well for a separate master light of each {{ mixed.name }}.</template>
                        </p>

                        <section v-for="type in types" :key="type.key" class="mb-5">
                            <div class="flex items-center justify-between gap-3 mb-2 pl-3">
                                <label class="flex items-center gap-3 text-base font-semibold" :class="{ 'cursor-pointer': !locked(shown(type)) }">
                                    <input type="checkbox" class="w-5 h-5" :checked="state(shown(type)) === 'all'" :indeterminate="state(shown(type)) === 'some'"
                                           :disabled="locked(shown(type))" @change="tick(shown(type), $event.target.checked)">
                                    {{ type.label }}
                                </label>
                                <span class="text-sm text-gray-600">{{ newIds(type.items).length }} files to add</span>
                            </div>

                            <div v-for="group in type.groups" :key="group.key" class="border border-gray-200 rounded-lg mb-2 ml-4 sm:ml-8 overflow-hidden">
                                <div class="flex items-center gap-3 px-3 bg-gray-50 text-sm">
                                    <input v-if="shownItems(group).length" type="checkbox" class="w-5 h-5 flex-shrink-0" :aria-label="'Select all ' + group.title + ' ' + group.rig"
                                           :checked="state(shownItems(group)) === 'all'" :indeterminate="state(shownItems(group)) === 'some'"
                                           :disabled="locked(shownItems(group))" @change="tick(shownItems(group), $event.target.checked)">
                                    <button type="button" class="flex-1 flex items-center justify-between gap-3 py-2 text-left" style="min-width: 0" :aria-expanded="isOpen(group)" @click="open[group.key] = !isOpen(group)">
                                        <span style="min-width: 0"><strong>{{ group.title }}</strong> <span class="text-gray-600 break-words">{{ group.rig }}</span>
                                            <span v-if="missing(group)" class="dash-pill bg-red-100 text-red-800 ml-1">{{ missing(group) }} without flats</span>
                                            <span v-if="missingSettings(group).length" class="dash-pill bg-red-100 text-red-800 ml-1">None with {{ missingSettings(group).map(settingsText).join(' or ') }}</span></span>
                                        <span class="flex items-center gap-2 text-gray-600 whitespace-nowrap">
                                            {{ type.key === 'flats' ? group.sessions + (group.sessions === 1 ? ' session' : ' sessions') : group.items.filter(isTicked).length + ' of ' + group.items.length + (group.items.length === 1 ? ' set' : ' sets') }}
                                            <span aria-hidden="true">{{ isOpen(group) ? '▾' : '▸' }}</span>
                                        </span>
                                    </button>
                                </div>
                                <div v-if="isOpen(group)">
                                    <!-- Flats: a row for each imaging session, or for each camera angle it used -->
                                    <div v-for="light in type.key === 'flats' ? group.items : []" :key="light.key" class="border-t border-gray-100 text-sm">
                                        <component :is="light.options.length ? 'label' : 'div'" class="flex items-start gap-3 px-3 py-2" :class="{ 'cursor-pointer hover:bg-blue-50': light.options.length && !inSession(light) }">
                                            <input v-if="light.options.length" type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="isTicked(light)" :disabled="inSession(light)" @change="tick([light], $event.target.checked)">
                                            <span v-else class="w-5 flex-shrink-0 text-center text-red-800 font-bold" aria-hidden="true">!</span>
                                            <span class="flex-1 grid sm:grid-cols-2 gap-x-4 gap-y-1" style="min-width: 0">
                                                <span>
                                                    <strong>{{ dashDate(light.date) }}</strong> · {{ light.lights }} {{ light.lights === 1 ? 'light' : 'lights' }}<template v-if="light.angle !== null"> · angle {{ degrees(light.angle) }}</template><template v-if="light.gain !== null"> · gain {{ light.gain }}</template>
                                                    <span class="block text-xs text-gray-500 font-mono break-all">{{ light.imaging_session_id }}</span>
                                                </span>
                                                <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                    <flat-set v-if="isTicked(light)" :light="light" :option="optionOf(light)" :set="setOf(light)" :age="age"></flat-set>
                                                    <span v-else-if="!light.options.length" class="text-red-800">No match found</span>
                                                    <span v-else-if="!light.best" class="text-red-800">No flats{{ light.gain === null ? '' : ' with gain ' + light.gain }} within 90 days</span>
                                                    <span v-else class="text-gray-600">No flats chosen</span>
                                                    <button v-if="light.options.length > (light.best ? 1 : 0)" type="button" class="text-blue-700 underline" :aria-expanded="!!all[light.key]"
                                                            @click="all[light.key] = !all[light.key]">{{ all[light.key] ? 'Close' : isTicked(light) ? 'Change' : 'Choose from ' + light.options.length }}</button>
                                                </span>
                                            </span>
                                        </component>
                                        <fieldset v-if="all[light.key]" class="ml-11 mr-3 mb-3 border border-gray-200 rounded">
                                            <legend class="sr-only">Flats for {{ dashDate(light.date) }}</legend>
                                            <label v-for="(option, i) in light.options" :key="option.set" class="flex items-start gap-3 px-3 py-2 cursor-pointer hover:bg-blue-50" :class="{ 'border-t border-gray-100': i }">
                                                <input type="radio" class="w-4 h-4 mt-1 flex-shrink-0" :name="light.key" :checked="choice[light.key] === option.set" @change="choice[light.key] = option.set">
                                                <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                    <flat-set :light="light" :option="option" :set="group.sets[option.set]" :age="age"></flat-set>
                                                    <span v-if="option.set === light.best" class="text-gray-600">Best match</span>
                                                </span>
                                            </label>
                                        </fieldset>
                                    </div>

                                    <!-- Darks and bias: a row for each set -->
                                    <label v-for="set in type.key === 'flats' ? [] : shownItems(group)" :key="set.key" class="flex items-start gap-3 px-3 py-2 border-t border-gray-100 text-sm"
                                           :class="{ 'cursor-pointer hover:bg-blue-50': !inSession(set) }">
                                        <input type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="isTicked(set)" :disabled="inSession(set)" @change="tick([set], $event.target.checked)">
                                        <span class="flex-1" style="min-width: 0">
                                            <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                                                <strong>{{ dashDate(set.capture_date) }}</strong>
                                                <span>{{ set.file_count }} files</span>
                                                <span v-if="settingsText(set.settings)">{{ settingsText(set.settings) }}</span>
                                                <template v-if="mismatch(set)">
                                                    <span>lights {{ set.light_settings.map(settingsText).filter(Boolean).join(' or ') }}</span>
                                                    <span class="dash-pill bg-yellow-100 text-yellow-800">Mismatched {{ mismatch(set) }}</span>
                                                </template>
                                                <span v-if="inSession(set)" class="dash-pill bg-blue-100 text-blue-800">In this set</span>
                                                <span v-else-if="set.file_ids.length < set.file_count">{{ set.file_ids.length }} not in this set yet</span>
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
                    <span class="text-sm text-gray-700" aria-live="polite">{{ types.length ? tickedIds.length + ' files to add' : '' }}{{ changedChoices.length ? ', flats changed for ' + changedChoices.length + (changedChoices.length === 1 ? ' group of lights' : ' groups of lights') : '' }}</span>
                    <span class="flex gap-2">
                        <button type="button" class="dash-button" @click="close">{{ types.length ? 'Cancel' : 'Close' }}</button>
                        <button v-if="types.length" type="button" class="dash-button primary" :disabled="!(tickedIds.length || changedChoices.length) || adding" @click="add">{{ adding ? 'Saving…' : tickedIds.length ? 'Add' : 'Save' }}</button>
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
            ticked: {},  // set of darks or bias -> true
            choice: {},  // lights -> the flat set to use, or null
            open: {},    // group key -> true or false, once clicked
            all: {},     // group or lights -> true when the other sets are shown
        };
    },

    computed: {
        // Each group's items are what gets ticked: sets of darks or bias, or lights that need flats
        types() {
            return Object.entries(CALIBRATION_TYPES).map(([key, label]) => {
                const groups = {};
                const group = (title, rig) => groups[`${key}|${title}|${rig}`] ||= { key: `${key}|${title}|${rig}`, title, rig, items: [], sets: {} };
                if (key === 'flats') {
                    const groupOf = (x) => group(x.filter, `${x.camera} · ${x.telescope}`);
                    for (const light of this.matches.flat_lights || []) {
                        const g = groupOf(light);
                        g.items.push({ ...light, key: [g.key, light.imaging_session_id, light.date, light.angle, light.gain].join('|'), sets: g.sets, suggested: !!(light.picked || light.best) });
                    }
                    for (const set of this.matches.flat_sets || []) groupOf(set).sets[set.set] = set;
                    for (const g of Object.values(groups)) g.sessions = new Set(g.items.map(i => i.imaging_session_id + i.date)).size;
                } else {
                    for (const match of this.matches[key] || []) {
                        const g = key === 'darks' ? group(`${match.exposure_times.join(', ')} s`, match.camera) : group(match.camera, '');
                        g.items.push({ ...match, key: [g.key, match.capture_session_id, match.capture_date, match.settings].join('|') });
                    }
                }
                return { key, label, groups: Object.values(groups), items: Object.values(groups).flatMap(g => g.items) };
            }).filter(type => type.groups.length);
        },

        // Cameras with several gains or offsets among their lights, and the darks and bias that
        // are in the set or ticked. WBPP must be told to keep those apart
        mixed() {
            const cameras = {};
            for (const set of this.types.flatMap(t => t.items).filter(i => !i.options)) {
                const camera = cameras[set.camera] ||= { lights: [], all: [] };
                camera.lights.push(...set.light_settings);
                camera.all.push(...set.light_settings, ...(this.isTicked(set) || set.file_ids.length < set.file_count ? [set.settings] : []));
            }
            const values = (settings, i) => [...new Set(settings.map(s => s[i]).filter(v => v !== null))].sort((a, b) => a - b);
            return Object.entries(cameras).flatMap(([camera, { lights, all }]) => ['gain', 'offset'].map((name, i) => (
                { camera, name, values: values(all, i), lights: values(lights, i).length > 1 }))).filter(m => m.values.length > 1);
        },

        needed() {
            return this.tickedIds.length > 0 || this.types.some(type => type.groups.some(g => this.missing(g) || this.missingSettings(g).length));
        },

        tickedIds() {
            return this.newIds(this.types.flatMap(t => t.items));
        },

        // What to remember for lights whose flats differ from the best match, or no longer do
        changedChoices() {
            return this.types.flatMap(t => t.items).filter(i => i.options).map(light => {
                const chosen = this.choice[light.key];
                return { light, set: chosen && chosen !== light.best ? chosen : null };
            }).filter(({ light, set }) => set !== light.picked).map(({ light, set }) => ({ light_ids: light.light_ids, set }));
        },
    },

    methods: {
        dashDate,
        degrees,
        settingsText,

        async findCalibrationFiles(sessionId, sessionName = '') {
            const request = ++this.request;
            Object.assign(this, { show: true, loading: true, adding: false, sessionId, sessionName, matches: {}, ticked: {}, choice: {}, open: {}, all: {} });
            try {
                const { data } = await ApiService.processingSessions.getCalibrationMatches(sessionId);
                if (request !== this.request) return;
                this.matches = data;
                this.tick(this.types.flatMap(t => t.items).filter(i => i.suggested), true);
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
                // Before the files, so that they are sorted into folders just once
                if (this.changedChoices.length) await ApiService.processingSessions.setFlatChoices(this.sessionId, this.changedChoices);
                if (count) await ApiService.processingSessions.addFiles(this.sessionId, this.tickedIds);
                this.close();
                alert(count ? `Added ${count} calibration files to the set.` : 'Saved your choice of flats.');
                this.$root.refreshPage?.();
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

        setOf(light) {
            return light.sets[this.choice[light.key]];
        },

        optionOf(light) {
            return light.options.find(o => o.set === this.choice[light.key]);
        },

        // Nothing left to add; shown as ticked, and can't be changed here
        inSession(item) {
            const files = (item.options ? this.setOf(item) : item)?.file_ids;
            return !!files && !files.length;
        },

        isTicked(item) {
            return item.options ? !!this.choice[item.key] : this.inSession(item) || !!this.ticked[item.key];
        },

        // What keeps a set from fitting any of the lights: 'gain', 'offset' or ''
        mismatch({ settings, light_settings: needed }) {
            if (needed.some(n => settingsFit(n, settings))) return '';
            return needed.some(n => sameSetting(n[0], settings[0])) ? 'offset' : 'gain';
        },

        locked(sets) {
            return sets.every(this.inSession);
        },

        tick(items, on) {
            for (const item of items) {
                if (!item.options) this.ticked[item.key] = on;
                else if (!on && this.inSession(item)) continue;
                else if (!on || !this.choice[item.key]) this.choice[item.key] = on ? item.picked || item.best || item.options[0].set : null;
            }
        },

        state(items) {
            const count = items.filter(this.isTicked).length;
            return !count ? 'none' : count === items.length ? 'all' : 'some';
        },

        // Several lights can use one flat set; each file is sent once
        newIds(items) {
            return [...new Set(items.filter(this.isTicked).flatMap(i => (i.options ? this.setOf(i) : i).file_ids))];
        },

        missing(group) {
            return group.items.filter(i => i.options && !i.best && !this.isTicked(i)).length;
        },

        // Gains and offsets of the lights that no set of darks or bias fits
        missingSettings(group) {
            const sets = group.items.filter(i => !i.options);
            return (sets[0]?.light_settings || []).filter(needed => !sets.some(s => settingsFit(needed, s.settings)));
        },

        // A long list starts closed
        isOpen(group) {
            return this.open[group.key] ?? this.types.reduce((sum, t) => sum + t.groups.length, 0) <= 8;
        },

        // The items that select all covers. Darks and bias that are neither needed nor ticked stay
        // behind a button; lights without recent flats are left for you to choose
        shownItems(group) {
            return group.items.filter(i => i.options ? i.best || this.isTicked(i) : this.all[group.key] || i.suggested || this.isTicked(i));
        },

        shown(type) {
            return type.groups.flatMap(this.shownItems);
        },

        hiddenSets(group) {
            return group.items.filter(i => !i.options).length && group.items.length - this.shownItems(group).length;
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

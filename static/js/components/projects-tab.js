/**
 * Projects of Target Scheduler, on all computers: what was taken, what is left, and if the season is long enough.
 */

const PROJECT_FILTERS = 'fitscat_project_filters';  // what was chosen on the page, kept in the browser
const PROJECT_IMPORT = 'fitscat_project_import';  // what was chosen for each profile, kept in the browser
const PROJECT_MONTHS = 6;  // on the chart of the seasons
const PROJECT_DAY = 86400000;

// At noon, so that a change of the clock doesn't matter
const projectDay = (text) => new Date(`${text.slice(0, 10)}T12:00:00`);
const projectDate = (text) => projectDay(text).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const projectHours = (hours) => `${hours >= 100 ? Math.round(hours) : Number(hours.toFixed(1))} h`;

// The usual exposure plans: for each filter the seconds to choose from, and how many of the usual length
const PROJECT_PLANS = {
    Broadband: { seconds: [5, 15, 30, 60, 120], usual: 60, filters: { L: 240, R: 80, G: 80, B: 80 } },
    Narrowband: { seconds: [30, 60, 120, 300], usual: 300, filters: { S: 90, H: 90, O: 90 } },
};
const PROJECT_FILTER_NAMES = { l: 'L', lum: 'L', luminance: 'L', r: 'R', red: 'R', g: 'G', green: 'G', b: 'B', blue: 'B',
                               s: 'S', sii: 'S', s2: 'S', h: 'H', ha: 'H', halpha: 'H', o: 'O', oiii: 'O', o3: 'O' };
// "Ha_4nm" and "Ha-3nm" are both H
const projectFilter = (name) => PROJECT_FILTER_NAMES[name.toLowerCase().split(/[^a-z0-9]/)[0]];
// By the names that Target Scheduler shows, with the values it lets one choose
const PROJECT_SETTINGS = {
    priority: { name: 'Priority', choices: [[0, 'Low'], [1, 'Normal'], [2, 'High']] },
    minimum_time: { name: 'Minimum Time', choices: [5, 10, 20, 30, 60, 90, 120, 150, 180, 210, 240].map(m => [m, `${m} min`]) },
    minimum_altitude: { name: 'Minimum Altitude', choices: [[0, 'Off'], ...Array.from({ length: 12 }, (_, i) => [5 * i + 5, `${5 * i + 5}°`])] },
    maximum_altitude: { name: 'Maximum Altitude', choices: [[0, 'Off'], ...Array.from({ length: 8 }, (_, i) => [5 * i + 50, `${5 * i + 50}°`])] },
    horizon: { name: 'Use Custom Horizon' },
    offset: { name: 'Horizon Offset', unit: '°', most: 90, step: 'any' },
    meridian: { name: 'Meridian Window', unit: ' min', most: 720 },
    filter_switch: { name: 'Filter Switch Frequency', unit: '', most: 999 },
    dither: { name: 'Dither After Every', unit: '', most: 999 },
    smart: { name: 'Smart Exposure Selection' },
    grader: { name: 'Enable Image Grader' },
    flats: { name: 'Flats Handling', choices: [[0, 'Off'], ...[1, 2, 3, 5, 7, 10, 14].map(n => [n, String(n)]), [100, 'Target Completion'], [200, 'Use With Immediate']] },
};
const projectSetting = (key, value) => {
    const { choices, unit } = PROJECT_SETTINGS[key];
    return choices ? choices.find(c => c[0] === value)?.[1] ?? String(value) : unit === undefined ? (value ? 'on' : 'off') : `${value}${unit}`;
};
const usualPlans = () => Object.fromEntries(Object.entries(PROJECT_PLANS).map(([kind, { usual, filters }]) =>
    [kind, Object.entries(filters).map(([letter, count]) => ({ letter, on: true, lines: [{ seconds: usual, count }] }))]));

/**
 * Chooses targets of a wish list, and makes the file that Target Scheduler imports.
 * Target Scheduler can copy a project with its settings, and its import can copy the exposure plans
 * of a target that is there already. So this finds the ones to copy, and lists the steps.
 */
const ImportWishList = {
    props: { computers: Array, computer: String, profile: Object },
    emits: ['close'],
    data: () => ({ lists: null, wishes: [], listId: null, left: [], error: '', failed: '', done: false, rig: null, source: null, kind: null, plan: null, title: null, mixes: usualPlans(), settings: null, saving: false, PROJECT_PLANS, PROJECT_SETTINGS, projectHours }),

    computed: {
        listed() { return this.wishes.filter(w => w.list_id === this.listId); },
        chosen() { return this.listed.filter(w => !this.left.includes(w.id)); },
        list() { return this.lists.find(l => l.id === this.listId); },

        // One for each profile of each computer
        rigs() {
            return this.computers.flatMap(c => c.profiles.map(p => ({
                key: `${c.id} ${p.name}`, computer: c, profile: p, name: `${c.name} · ${p.name}`, projects: c.projects.filter(o => o.profile === p.name),
            }))).filter(r => r.projects.length);
        },
        // The one on the page, or else the one with the camera and telescope of the list
        usualRig() {
            const like = (r) => this.listed.filter(w => w.camera === r.profile.camera).length * 2 + this.listed.filter(w => w.telescope === r.profile.telescope).length;
            const shown = (r) => r.computer.name === this.computer && (!this.profile || r.profile.name === this.profile.name);
            return [...this.rigs].sort((a, b) => like(b) - like(a) || shown(b) - shown(a) || b.profile.in_use - a.profile.in_use)[0];
        },
        saved() { return JSON.parse(localStorage.getItem(PROJECT_IMPORT) || '{}')[this.at?.key] || {}; },
        at() { return this.rigs.find(r => r.key === this.rig) || this.usualRig; },

        panels() { return this.chosen.reduce((sum, w) => sum + w.columns * w.rows, 0); },
        mosaic() { return this.chosen.length > 0 && this.chosen.every(w => w.columns * w.rows > 1); },

        // The fewest targets to delete from the copy, and then the newest
        sources() {
            const fits = (p) => p.mosaic === this.mosaic;
            return this.at.projects.map((p, i) => [p, i]).sort(([a, i], [b, j]) => fits(b) - fits(a) || a.targets.length - b.targets.length || j - i).map(([p]) => p);
        },
        // "new" copies the settings of a project, "add" puts the targets in it. Otherwise it's a new one with the default settings
        into() {
            const [, how, id] = /^(new|add) (.*)$/.exec(this.source ?? this.saved.into ?? '') || [];
            const project = this.at.projects.find(p => p.id === id);
            if (project) return { how, project, changes: [] };
            // The one with the fewest changes, where deleting its targets is one too
            return this.sources.map(p => ({ how: 'default', project: p, changes: this.changes(p) }))
                .map(c => [c, c.changes.length + (c.project.targets.length ? 1 : 0) + (c.project.mosaic !== this.mosaic ? 1 : 0)]).sort((a, b) => a[1] - b[1])[0][0];
        },
        // Those that were saved, or else what most projects of the profile have
        defaults() {
            const usual = (key) => {
                const counts = new Map();
                this.at.projects.forEach(p => counts.set(p.settings[key], (counts.get(p.settings[key]) || 0) + 1));
                return [...counts].sort((a, b) => b[1] - a[1])[0][0];
            };
            return this.at.profile.defaults.project || Object.fromEntries(Object.keys(PROJECT_SETTINGS).map(key => [key, usual(key)]));
        },
        defaultPlans() { return { ...usualPlans(), ...this.at.profile.defaults.plans }; },
        newSettings() { return JSON.stringify(this.settings) !== JSON.stringify(Object.fromEntries(Object.keys(this.settings).map(k => [k, this.defaults[k]]))); },
        newPlans() { return this.how !== 'like' && JSON.stringify(this.mixes[this.how]) !== JSON.stringify(this.defaultPlans[this.how]); },
        settingsText() {
            const s = this.settings, say = (key) => projectSetting(key, s[key]);
            return [`${say('priority')} priority`, `at least ${say('minimum_time')}`, s.horizon ? `horizon + ${say('offset')}` : 'no custom horizon', `dither every ${s.dither}`, `filter switch ${s.filter_switch}`].join(', ');
        },

        // Each set of exposure plans once, the most used first
        plans() {
            const sets = new Map(), names = {};
            this.at.projects.forEach(project => project.targets.filter(t => t.plans.length).forEach(target => {
                names[target.name] = (names[target.name] || 0) + 1;
                const key = target.plans.map(p => `${p.template} ${p.exposure} ${p.desired}`).sort().join('|');
                if (!sets.has(key)) sets.set(key, { key, used: new Set(), targets: [] });
                sets.get(key).used.add(project.id);
                sets.get(key).targets.push(target);
            }));
            // Target Scheduler lists the targets by name only, and its API doesn't say which plans are off. One that took frames was on
            const unused = (t) => t.plans.filter(p => !p.acquired).length;
            return [...sets.values()].map(({ key, used, targets }) => {
                const target = [...targets].sort((a, b) => (names[a.name] > 1) - (names[b.name] > 1) || unused(a) - unused(b))[0];
                return { key, used: used.size, target, twice: names[target.name] > 1, unsure: unused(target) > 0,
                         hours: target.plans.reduce((sum, p) => sum + p.desired * p.exposure, 0) / 3600, text: this.describe(target.plans) };
            }).sort((a, b) => b.used - a.used || a.target.name.localeCompare(b.target.name));
        },
        // The filter and exposure template of this profile for each letter, the most used if there are more
        filters() {
            const counts = {};
            this.at.projects.forEach(project => project.targets.forEach(t => t.plans.forEach(p => {
                const letter = projectFilter(p.filter), key = JSON.stringify([p.filter, p.template]);
                if (letter) (counts[letter] ??= {})[key] = (counts[letter][key] || 0) + 1;
            })));
            return Object.fromEntries(Object.entries(counts).map(([letter, found]) => {
                const [name, template] = JSON.parse(Object.entries(found).sort((a, b) => b[1] - a[1])[0][0]);
                return [letter, { name, template }];
            }));
        },
        // Only for a profile that has all of the filters. "like" takes the plans of a target as they are
        kinds() { return Object.keys(PROJECT_PLANS).filter(kind => Object.keys(PROJECT_PLANS[kind].filters).every(letter => this.filters[letter])); },
        how() {
            const kind = this.kind ?? this.saved.kind;
            return kind === 'like' || this.kinds.includes(kind) ? kind : this.kinds[0] || 'like';
        },
        wanted() {
            if (this.how === 'like') return [];
            return this.mixes[this.how].filter(f => f.on).flatMap(f => f.lines.filter(l => l.count > 0).map(l => ({ letter: f.letter, ...l })));
        },
        // The plans that need the fewest changes after the import
        closest() {
            return this.plans.map(set => ({ set, edits: this.edits(set.target.plans) })).sort((a, b) => a.edits.length - b.edits.length)[0];
        },
        copied() { return this.how === 'like' ? this.plans.find(p => p.key === (this.plan ?? this.saved.plan)) || this.plans[0] : this.closest?.set; },
        each() { return this.how === 'like' ? this.copied?.hours || 0 : this.wanted.reduce((sum, w) => sum + w.seconds * w.count, 0) / 3600; },
        hours() { return this.each * this.panels; },
        nights() { const pace = this.at.computer.pace; return pace ? Math.ceil(this.hours / pace.night) : 0; },

        usualTitle() {
            const one = this.chosen.length === 1 ? this.chosen[0] : null;
            return one ? one.target.common || one.name : this.list?.name || '';
        },
        name() { return (this.title ?? this.usualTitle).trim(); },

        steps() {
            const { how, project, changes } = this.into, from = this.copied, steps = [];
            if (how !== 'add') {
                steps.push(`Copy the project “${project.name}”, paste it on the profile, and name the copy “${this.name}”.`);
                const many = project.targets.length;
                if (many) steps.push(many === 1 ? 'Delete the target that came with the copy.' : `Delete the ${many} targets that came with the copy.`);
            }
            if (changes.length) steps.push({ text: 'Change these settings of the copy:', parts: changes });
            const into = how !== 'add' ? this.name : project.name;
            steps.push(`On the profile, open the import. Under Import Targets choose the file, the project “${into}”${from ? ` and the target template “${from.target.name}”` : ''}, and import it.`);
            if (from?.twice) steps.push(`This profile has more than one target named “${from.target.name}”. Check that the exposure plans are ${from.text}.`);
            if (this.how !== 'like' && this.closest?.edits.length) steps.push({ text: `Change the exposure plans of ${this.panels === 1 ? 'the new target' : `each of the ${this.panels} new targets`}:`, parts: this.closest.edits });
            if (from?.unsure) steps.push('Check that the exposure plans are turned on. AstroCat can\'t see that.');
            if (how !== 'add' && project.mosaic !== this.mosaic) steps.push(`Turn “Mosaic Project” ${this.mosaic ? 'on' : 'off'}.`);
            if (project.state !== 'active') steps.push('Set the project to Active when it should be imaged.');
            return steps.map(step => step.text ? step : { text: step, parts: [] });
        },
    },

    watch: {
        chosen() { this.done = false; },
        listId() { this.rig = this.title = null; },
        at: {
            immediate: true,
            handler(now, before) {
                if (!now || now.key === before?.key) return;
                this.source = this.plan = this.kind = null;
                this.settings = { ...this.defaults };
                this.mixes = JSON.parse(JSON.stringify(this.defaultPlans));
            },
        },
    },

    async mounted() {
        this.$refs.close.focus();
        try {
            const { lists, wishes } = (await ApiService.planner.getWishes()).data;
            this.wishes = wishes;
            this.listId = lists[0]?.id ?? null;
            this.lists = lists;
        } catch (e) {
            this.error = 'The wish lists could not be loaded.';
        }
    },

    methods: {
        // "L 240, R, G, B 80 × 60 s": the filters with the same exposure together
        describe(plans) {
            const exposures = new Map();
            for (const p of plans) {
                const counts = exposures.get(p.exposure) || exposures.set(p.exposure, new Map()).get(p.exposure);
                counts.set(p.desired, [...(counts.get(p.desired) || []), p.filter]);
            }
            return [...exposures].map(([seconds, counts]) => [...counts].map(([desired, filters]) => `${filters.join(', ')} ${desired}`).join(' + ') + ` × ${seconds} s`).join('; ');
        },
        changes(project) {
            return Object.keys(PROJECT_SETTINGS).filter(key => this.settings[key] !== project.settings[key] && !(key === 'offset' && !this.settings.horizon))
                .map(key => `${PROJECT_SETTINGS[key].name}: ${projectSetting(key, this.settings[key])} instead of ${projectSetting(key, project.settings[key])}`);
        },
        async saveDefaults(values) {
            this.saving = true;
            this.failed = '';
            try {
                this.at.profile.defaults = (await ApiService.projects.saveDefaults({ profile: this.at.profile.id, ...values })).data;
            } catch (e) {
                this.failed = 'The defaults could not be saved. Check the numbers.';
            } finally {
                this.saving = false;
            }
        },
        // What to change in a target's plans to get the wanted ones
        edits(plans) {
            const left = plans.map(p => ({ letter: projectFilter(p.filter), filter: p.filter, seconds: p.exposure, count: p.desired }));
            const take = (test) => { const i = left.findIndex(test); return i < 0 ? null : left.splice(i, 1)[0]; };
            const open = this.wanted.filter(w => !take(p => p.letter === w.letter && p.seconds === w.seconds && p.count === w.count));
            const changes = [], more = [];
            // The same length first, so that only the number changes
            const rest = open.filter(w => {
                const old = take(p => p.letter === w.letter && p.seconds === w.seconds);
                if (old) changes.push(`${old.filter} ${w.seconds} s: ${w.count} exposures instead of ${old.count}`);
                return !old;
            });
            for (const w of rest) {
                const old = take(p => p.letter === w.letter);
                if (old) changes.push(`${old.filter}: ${w.count} × ${w.seconds} s instead of ${old.count} × ${old.seconds} s`);
                else more.push(`Add ${this.filters[w.letter].name}: ${w.count} × ${w.seconds} s, with the exposure template “${this.filters[w.letter].template}”`);
            }
            return [...changes, ...more, ...left.map(p => `Delete ${p.filter}: ${p.count} × ${p.seconds} s`)];
        },
        free(filter) { return PROJECT_PLANS[this.how].seconds.filter(s => !filter.lines.some(l => l.seconds === s)); },
        addLine(filter) { filter.lines.push({ seconds: this.free(filter).at(-1), count: filter.lines[0].count }); },

        // The target in this profile that has nearly the same position
        known(wish) {
            const rad = Math.PI / 180;
            for (const project of this.at?.projects || []) {
                for (const t of project.targets) {
                    const cos = Math.sin(t.dec * rad) * Math.sin(wish.dec * rad) + Math.cos(t.dec * rad) * Math.cos(wish.dec * rad) * Math.cos((t.ra - wish.ra) * rad);
                    if (Math.acos(Math.min(1, cos)) / rad * 60 < Math.min(wish.width, wish.height) / 2) return project.name;
                }
            }
            return '';
        },
        tick(wish) { this.left = this.left.includes(wish.id) ? this.left.filter(id => id !== wish.id) : [...this.left, wish.id]; },
        about(wish) {
            const panels = wish.columns * wish.rows;
            return [wish.target.common, `${wish.camera} · ${wish.telescope}`, panels > 1 ? `${panels} panels` : ''].filter(Boolean).join(' · ');
        },
        download() {
            TargetScheduler.download(this.chosen, `AstroCat ${this.list.name} ${new Date().toLocaleDateString('sv')}`);
            this.done = true;
            if (!this.at) return;
            const { how, project } = this.into;
            const all = JSON.parse(localStorage.getItem(PROJECT_IMPORT) || '{}');
            // A project to add to is for this time only
            all[this.at.key] = { into: how === 'new' ? `new ${project.id}` : how === 'add' ? all[this.at.key]?.into : '', kind: this.how, plan: this.how === 'like' ? this.copied?.key : all[this.at.key]?.plan };
            localStorage.setItem(PROJECT_IMPORT, JSON.stringify(all));
        },
    },

    template: `
        <div data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <form class="bg-white rounded-lg w-full max-w-2xl flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="import-title" @submit.prevent="download">
                <h3 id="import-title" class="text-lg font-bold px-5 py-4 border-b">Import wish list</h3>
                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <p v-if="error" role="alert" class="text-red-700">{{ error }}</p>
                    <p v-else-if="!lists" class="text-gray-600">Loading the wish lists…</p>
                    <template v-else>
                        <label class="block mb-3">Wish list
                            <select v-model="listId" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="l in lists" :key="l.id" :value="l.id">{{ l.name }}</option></select>
                        </label>
                        <p v-if="!listed.length" class="text-gray-600">This list is empty. Add targets to it in the Planner.</p>
                        <label v-for="w in listed" :key="w.id" class="add-choice">
                            <input type="checkbox" :checked="!left.includes(w.id)" @change="tick(w)">
                            <span class="flex-1"><strong>{{ w.name }}</strong> <span class="text-gray-600">{{ about(w) }}</span>
                                <span v-if="known(w)" class="block" style="color: #b45309;">Already in the project {{ known(w) }}</span></span>
                        </label>
                        <template v-if="at && chosen.length">
                            <div class="grid sm:grid-cols-2 gap-3 mt-4">
                                <label class="block">Profile
                                    <select :value="at.key" @change="rig = $event.target.value" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="r in rigs" :key="r.key" :value="r.key">{{ r.name }}</option></select>
                                </label>
                                <label class="block">Project
                                    <select :value="into.how === 'default' ? '' : into.how + ' ' + into.project.id" @change="source = $event.target.value" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                                        <option value="">New, with the default settings</option>
                                        <optgroup label="New project, with the settings of"><option v-for="p in sources" :key="p.id" :value="'new ' + p.id">New, like {{ p.name }}</option></optgroup>
                                        <optgroup label="Add to a project"><option v-for="p in at.projects" :key="p.id" :value="'add ' + p.id">Add to {{ p.name }}</option></optgroup>
                                    </select>
                                </label>
                                <label v-if="into.how !== 'add'" class="block sm:col-span-2">Name of the new project
                                    <input :value="title ?? usualTitle" @input="title = $event.target.value" maxlength="100" required class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                                </label>
                                <details v-if="into.how === 'default'" class="sm:col-span-2">
                                    <summary class="cursor-pointer">Settings <span class="text-gray-600">{{ settingsText }}</span></summary>
                                    <div class="grid sm:grid-cols-2 gap-3 mt-2">
                                        <template v-for="(s, key) in PROJECT_SETTINGS" :key="key">
                                            <label v-if="s.choices" class="block">{{ s.name }}
                                                <select v-model="settings[key]" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-if="!s.choices.some(c => c[0] === settings[key])" :value="settings[key]">{{ settings[key] }}</option><option v-for="[value, text] in s.choices" :key="value" :value="value">{{ text }}</option></select>
                                            </label>
                                            <label v-else-if="s.unit === undefined" class="add-choice"><input v-model="settings[key]" type="checkbox">{{ s.name }}</label>
                                            <label v-else class="block">{{ s.name }}{{ s.unit.trim() && ' (' + s.unit.trim() + ')' }}
                                                <input v-model.number="settings[key]" type="number" min="0" :max="s.most" :step="s.step || 1" required :disabled="key === 'offset' && !settings.horizon" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                                            </label>
                                        </template>
                                    </div>
                                    <button v-if="newSettings" type="button" class="underline mt-2" :disabled="saving" @click="saveDefaults({ project: settings })">Save as the defaults of this profile</button>
                                </details>
                                <label v-if="kinds.length" class="block sm:col-span-2">Exposure plans
                                    <select :value="how" @change="kind = $event.target.value" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="k in kinds" :key="k" :value="k">{{ k }}</option><option value="like">Like another target</option></select>
                                </label>
                                <div v-if="how !== 'like'" class="sm:col-span-2 import-plans">
                                    <div v-for="f in mixes[how]" :key="how + f.letter" class="import-filter">
                                        <label class="add-choice"><input v-model="f.on" type="checkbox">{{ filters[f.letter].name }}</label>
                                        <div v-if="f.on">
                                            <div v-for="(line, i) in f.lines" :key="i" class="import-line">
                                                <input v-model.number="line.count" type="number" min="1" max="9999" required :aria-label="'Exposures with ' + filters[f.letter].name" class="border border-gray-300 rounded px-2 py-1">
                                                ×
                                                <select v-model="line.seconds" :aria-label="'Length with ' + filters[f.letter].name" class="border border-gray-300 rounded px-2 py-1"><option v-for="s in PROJECT_PLANS[how].seconds" :key="s" :value="s" :disabled="s !== line.seconds && !free(f).includes(s)">{{ s }} s</option></select>
                                                <button v-if="f.lines.length > 1" type="button" class="underline" @click="f.lines.splice(i, 1)">Remove</button>
                                                <button v-if="i === f.lines.length - 1 && free(f).length" type="button" class="underline" @click="addLine(f)">Add a length</button>
                                            </div>
                                        </div>
                                    </div>
                                    <button v-if="newPlans" type="button" class="underline mt-1" :disabled="saving" @click="saveDefaults({ plans: { [how]: mixes[how] } })">Save as the {{ how.toLowerCase() }} defaults of this profile</button>
                                </div>
                                <label v-else-if="copied" class="block sm:col-span-2">{{ kinds.length ? 'Like' : 'Exposure plans' }}
                                    <select :value="copied.key" @change="plan = $event.target.value" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="p in plans" :key="p.key" :value="p.key">{{ p.text }} ({{ projectHours(p.hours) }}, like {{ p.target.name }})</option></select>
                                </label>
                            </div>
                            <p v-if="each" class="mt-2">{{ panels === 1 ? '' : panels + ' targets with ' + projectHours(each) + ' each: ' }}<strong>{{ projectHours(hours) }}</strong> in all<template v-if="nights">, about {{ nights }} {{ nights === 1 ? 'night' : 'nights' }} at the average pace</template>.</p>
                            <p v-if="failed" role="alert" class="mt-2 text-red-700">{{ failed }}</p>
                            <p class="mt-4 font-semibold">In Target Scheduler, after you download the file</p>
                            <ol class="list-decimal pl-5 mt-1 space-y-1"><li v-for="step in steps" :key="step.text">{{ step.text }}<ul v-if="step.parts.length" class="list-disc pl-5"><li v-for="part in step.parts" :key="part">{{ part }}</li></ul></li></ol>
                            <p v-if="chosen.length > 1" class="mt-2 text-gray-600">For a project for each target, repeat these steps and choose one target at a time under Import Type Filter.</p>
                        </template>
                        <p v-else-if="!at" class="mt-4 text-gray-600">Target Scheduler only takes new targets from a file. Download it, and then choose it for the bulk import of targets in the project that you want. The exposure plans are added there.</p>
                    </template>
                </div>
                <div class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <span class="mr-auto text-gray-600" aria-live="polite">{{ done ? 'Downloaded.' : '' }}</span>
                    <button ref="close" type="button" data-dialog-close class="dash-button" @click="$emit('close')">Close</button>
                    <button type="submit" class="dash-button primary" :disabled="!chosen.length || (at && how !== 'like' && !wanted.length)">Download file</button>
                </div>
            </form>
        </div>
    `,
};

const PROJECT_NINA = '#2563eb';

// Just past this azimuth, as two points can share one
const horizonAt = (points, azimuth) => {
    const i = points.findIndex(([a], n) => n && azimuth < a && azimuth >= points[n - 1][0]);
    if (i < 0) return points[points.length - 1][1];
    const [[a, low], [b, high]] = [points[i - 1], points[i]];
    return low + (high - low) * (azimuth - a) / (b - a);
};

/** N.I.N.A.'s horizon on a computer over the one here, and a form to keep it as a new one. */
const HorizonOverlay = {
    mixins: [plannerWidth],
    props: { computer: Object },
    emits: ['imported'],
    data() {
        return { PLANNER, PROJECT_NINA, height: 250, left: 34, right: 12, top: 10, bottom: 22, pointed: null, name: `${this.computer.name} N.I.N.A.`.slice(0, 50), use: true, busy: false, error: '' };
    },

    computed: {
        apart() { return this.computer.horizon.apart; },
        theirs() { return wholeHorizon(this.apart.their_points); },
        ours() { return wholeHorizon(this.apart.our_points); },
        most() { return Math.min(90, Math.ceil((Math.max(...[...this.theirs, ...this.ours].map(p => p[1])) + 5) / 15) * 15); },
        ticks() { return Array.from({ length: this.most / 15 + 1 }, (_, i) => i * 15); },
        shown() { return this.pointed === null ? null : { theirs: Math.round(horizonAt(this.theirs, this.pointed)), ours: Math.round(horizonAt(this.ours, this.pointed)) }; },
        tip() { return plannerTip(this.x(this.pointed), this.width); },
    },

    methods: {
        plannerDirection,
        x(azimuth) { return +(this.left + azimuth / 360 * (this.width - this.left - this.right)).toFixed(1); },
        y(altitude) { return +(this.top + (1 - Math.min(this.most, Math.max(0, altitude)) / this.most) * (this.height - this.top - this.bottom)).toFixed(1); },
        line(points) { return points.map(([a, h]) => `${this.x(a)} ${this.y(h)}`).join('L'); },
        ground(points) { return `M${this.x(0)} ${this.y(0)}L${this.line(points)}L${this.x(360)} ${this.y(0)}Z`; },
        point(event) {
            const share = (event.clientX - this.$refs.chart.getBoundingClientRect().left - this.left) / (this.width - this.left - this.right);
            this.pointed = Math.min(359, Math.max(0, Math.round(share * 360)));
        },
        exportOurs() { downloadHorizon(this.computer.horizon.name, this.apart.our_points); },
        async keep() {
            this.busy = true;
            this.error = '';
            try {
                this.$emit('imported', (await ApiService.projects.importHorizon(this.computer.id, { name: this.name, use: this.use })).data);
            } catch (e) {
                const detail = e.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The horizon could not be imported.';
            } finally {
                this.busy = false;
            }
        },
    },

    template: `
        <div class="project-detail horizon-overlay">
            <div ref="chart" class="planner-chart" :style="{ height: height + 'px' }" role="img" :aria-label="'The horizon of N.I.N.A. on ' + computer.name + ' over ' + computer.horizon.name + ', from north through east, south and west. They differ most at ' + apart.azimuth + '°, with ' + apart.theirs + '° and ' + apart.ours + '°.'">
                <svg v-if="width" :width="width" :height="height" @pointermove="point" @pointerleave="pointed = null">
                    <rect :width="width" :height="height" fill="transparent"/>
                    <path :d="ground(ours)" :fill="PLANNER.ground"/>
                    <path :d="ground(theirs)" :fill="PROJECT_NINA" fill-opacity="0.12"/>
                    <g v-for="tick in ticks" :key="tick">
                        <line :x1="left" :x2="width - right" :y1="y(tick)" :y2="y(tick)" :stroke="tick ? PLANNER.grid : PLANNER.dark"/>
                        <text :x="left - 6" :y="y(tick) + 4" text-anchor="end">{{ tick }}°</text>
                    </g>
                    <path :d="'M' + line(ours)" fill="none" :stroke="PLANNER.limit" stroke-width="2" stroke-linejoin="round"/>
                    <path :d="'M' + line(theirs)" fill="none" :stroke="PROJECT_NINA" stroke-width="2" stroke-linejoin="round"/>
                    <text v-for="(name, i) in ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW', 'N']" :key="name + i" :x="x(i * 45)" :y="height - 5" text-anchor="middle">{{ name }}</text>
                    <line v-if="shown" :x1="x(pointed)" :x2="x(pointed)" :y1="top" :y2="height - bottom" :stroke="PLANNER.axis"/>
                </svg>
                <div v-if="shown" class="planner-tip" :style="tip">
                    <strong>{{ pointed }}°, {{ plannerDirection(pointed) }}</strong>
                    <span><i class="line" :style="{ background: PROJECT_NINA }"></i>N.I.N.A. {{ shown.theirs }}°</span>
                    <span><i class="line" :style="{ background: PLANNER.limit }"></i>AstroCat {{ shown.ours }}°</span>
                </div>
            </div>
            <div class="planner-legend">
                <span><i class="line" :style="{ background: PROJECT_NINA }"></i>N.I.N.A. on {{ computer.name }}</span>
                <span><i class="line" :style="{ background: PLANNER.limit }"></i>{{ computer.horizon.name }} in AstroCat</span>
                <span>Without the offsets of the projects</span>
            </div>
            <p v-if="apart.walls" class="mt-3">The points are the same, so there is nothing new to import. To get the walls in N.I.N.A. as well, <button type="button" class="link" @click="exportOurs">export {{ computer.horizon.name }}</button> and load the file there, in each profile.</p>
            <form class="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3" @submit.prevent="keep">
                <label>Import N.I.N.A.'s as <input v-model="name" type="text" maxlength="50" required autocomplete="off" class="px-3 py-2 border border-gray-300 rounded"></label>
                <label class="flex items-center gap-2"><input v-model="use" type="checkbox">Compare {{ computer.name }} with it from now on</label>
                <button type="submit" class="dash-button small" :disabled="busy">{{ busy ? 'Importing…' : 'Import' }}</button>
                <span class="text-gray-600">{{ computer.horizon.name }} stays as it is.</span>
            </form>
            <p v-if="error" role="alert" class="mt-2 text-red-700">{{ error }}</p>
        </div>
    `,
};

const ProjectsTab = {
    components: { 'dash-switch': DashSwitch, 'import-wish-list': ImportWishList, 'horizon-overlay': HorizonOverlay },

    data() {
        const { computer = '', profiles = {}, which = 'active' } = JSON.parse(localStorage.getItem(PROJECT_FILTERS) || '{}');
        return { computers: null, on: true, watch: 0, now: Date.now(), today: '', reading: false, error: '', computer, profiles, which, overlays: [], open: [], importing: false, projectHours };
    },

    computed: {
        // The forecast still counts the other profiles of the computer, as they share its nights
        shown() {
            return this.computers.filter(c => !this.computer || c.name === this.computer).map(c => {
                const profile = c.profiles.find(p => p.name === this.profiles[c.id]);
                if (!profile) return c;
                const projects = c.projects.filter(p => p.profile === profile.name);
                return { ...c, projects, profile, left: projects.reduce((sum, p) => sum + (p.state === 'active' ? p.left : 0), 0) };
            });
        },
        filters() { return JSON.stringify({ computer: this.computer, profiles: this.profiles, which: this.which }); },
        choices() { return [['', 'All'], ...this.computers.map(c => [c.name, c.name])]; },

        // The months of the chart, each with the part of the width that it has
        months() {
            const first = projectDay(this.today), end = this.end, months = [];
            for (let at = first; at < end;) {
                const next = new Date(at.getFullYear(), at.getMonth() + 1, 1, 12);
                months.push({ name: at.toLocaleDateString(undefined, { month: 'short' }), days: Math.round((Math.min(next, end) - at) / PROJECT_DAY) });
                at = next;
            }
            return months;
        },
        end() { const first = projectDay(this.today); return new Date(first.getFullYear(), first.getMonth() + PROJECT_MONTHS, 1, 12); },

        summary() {
            const active = this.shown.flatMap(c => c.projects).filter(p => p.state === 'active');
            const count = (test, one, many) => { const n = active.filter(test).length; return n ? `${n} ${n === 1 ? one : many}` : ''; };
            return [
                `${active.length} active ${active.length === 1 ? 'project' : 'projects'}`,
                count(p => p.verdict === 'this_season', 'should finish this season', 'should finish this season'),
                count(p => p.verdict === 'next_season', 'needs another season', 'need another season'),
                count(p => p.verdict === 'done', 'has reached its goal', 'have reached their goals'),
            ].filter(Boolean).join(', ') + '.';
        },
    },

    watch: {
        '$root.activeTab': { immediate: true, handler(tab) { if (tab === 'projects') this.load(); } },
        // Times such as "2 min ago" too
        computers() { this.now = Date.now(); },
        filters(filters) { localStorage.setItem(PROJECT_FILTERS, filters); },
    },

    mounted() {
        this.timer = setInterval(this.follow, 60000);
        document.addEventListener('visibilitychange', this.follow);
    },
    beforeUnmount() {
        clearInterval(this.timer);
        document.removeEventListener('visibilitychange', this.follow);
    },

    methods: {
        // What is known at once, and then what the computers say now
        async load() {
            this.error = '';
            try {
                this.show((await ApiService.projects.get()).data);
            } catch (e) {
                this.error = 'The projects could not be loaded.';
                return;
            }
            // The server watches them, unless that is turned off
            const old = (c) => !c.read_at ? !c.error : !this.watch && Date.now() - new Date(c.read_at) > 10 * 60000;
            if (this.computers.some(old)) this.refresh();
        },
        // While the page is open, whether the server has read something new
        async follow() {
            this.now = Date.now();
            if (this.$root.activeTab !== 'projects' || document.hidden || this.reading || !this.computers?.length) return;
            const key = (list) => JSON.stringify(list.map(c => [c.id, c.read_at, c.error]).sort((a, b) => a[0] - b[0]));
            try {
                const { data } = await ApiService.projects.getStatus();
                if (key(data.computers) !== key(this.computers) && !this.reading) this.show((await ApiService.projects.get()).data);
            } catch (e) { /* the next time */ }
        },
        async refresh() {
            if (this.reading) return;
            this.reading = true;
            this.error = '';
            try {
                this.show((await ApiService.projects.refresh()).data);
            } catch (e) {
                this.error = 'The computers could not be read.';
            } finally {
                this.reading = false;
            }
        },
        show({ computers, today, on, minutes }) {
            this.on = on;
            this.watch = minutes;
            this.today = today;
            this.computers = computers;
            if (!computers.some(c => c.name === this.computer)) this.computer = '';
        },

        // The ones to work on first, in the order that the forecast takes them
        projects(computer) {
            const order = { this_season: 0, next_season: 0, unknown: 0, waiting: 1, never: 2, empty: 3, done: 4 };
            return computer.projects.filter(p => this.which === 'all' || p.state === 'active').sort((a, b) =>
                (a.state !== 'active') - (b.state !== 'active') || (order[a.verdict] ?? 0) - (order[b.verdict] ?? 0) || b.priority - a.priority
                || (a.season?.days ?? 999) - (b.season?.days ?? 999) || a.name.localeCompare(b.name));
        },
        gear(computer, project) {
            const profile = computer.profiles.find(p => p.name === project.profile);
            return profile?.camera ? `${profile.camera} · ${profile.telescope}` : project.profile;
        },
        toggle(project) { this.open = this.open.includes(project.id) ? this.open.filter(id => id !== project.id) : [...this.open, project.id]; },
        overlay({ id }) { this.overlays = this.overlays.includes(id) ? this.overlays.filter(other => other !== id) : [...this.overlays, id]; },
        imported({ id }, projects) {
            this.overlays = this.overlays.filter(other => other !== id);
            this.show(projects);
        },
        percent(part, whole) { return `${whole ? Math.min(100, part / whole * 100) : 0}%`; },

        read(computer) {
            if (!computer.read_at) return computer.error || 'Not read yet';
            const minutes = Math.round((this.now - new Date(computer.read_at)) / 60000);
            const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : new Date(computer.read_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            return computer.offline ? `Offline, last read ${ago}` : `Last read ${ago}`;
        },
        // By the clock of N.I.N.A.'s computer. Only a plan that isn't over yet
        tonight(computer) {
            if (computer.profile && !computer.profile.in_use) return 'This profile isn\'t in use';
            if (!computer.tonight) return 'Not known';
            const plan = computer.tonight.filter(part => part.end.slice(0, 10) >= this.today);
            return plan.map(part => `${part.name} ${part.start.slice(11, 16)}–${part.end.slice(11, 16)}`).join(', ') || 'Nothing planned';
        },
        pace(computer) {
            if (!computer.pace) return 'Not enough frames yet to know the pace';
            return `About ${computer.pace.week} h a week and ${computer.pace.night} h a night${computer.profile && computer.profiles.length > 1 ? ', with all profiles' : ''}. ${projectHours(computer.left)} left.`;
        },
        horizonCaution({ name, horizon }) {
            if (horizon.apart) {
                const { side, azimuth, theirs, ours, walls, minor } = horizon.apart;
                if (minor && !walls) return `N.I.N.A.'s horizon on ${name} differs from ${horizon.name} here in a few narrow stretches, most of all in the ${side}. At azimuth ${azimuth}° it is ${theirs}° in N.I.N.A. and ${ours}° here. This page uses N.I.N.A.'s.`;
                if (walls) return `N.I.N.A. on ${name} has the same points as ${horizon.name} here, but turns its walls into slopes. At azimuth ${azimuth}°, in the ${side}, that is ${theirs}° instead of ${ours}°. This page uses N.I.N.A.'s.`;
                return `N.I.N.A.'s horizon on ${name} isn't like ${horizon.name} here. The biggest difference is in the ${side}, at azimuth ${azimuth}°: ${theirs}° in N.I.N.A. and ${ours}° here. This page uses N.I.N.A.'s.`;
            }
            if (!horizon.read) return `N.I.N.A.'s horizon on ${name} isn't known, so the planner's lowest altitude is used for the seasons.`;
            return '';
        },

        x(day) { const first = projectDay(this.today); return Math.max(0, Math.min(100, (projectDay(day) - first) / (this.end - first) * 100)); },
        // The season under way, or the next one if it's on the chart
        seasonBar({ season }) {
            if (!season) return null;
            if (season.all_year) return { left: '0%', width: '100%' };
            const from = season.now ? 0 : this.x(season.first), to = !season.now && season.last < season.first ? 100 : this.x(season.last);
            return to > from ? { left: `${from}%`, width: `${to - from}%` } : null;
        },
        needBar(project) {
            if (project.verdict === 'this_season') return { width: `${Math.max(1, this.x(project.finish))}%`, background: '#1e40af' };
            if (project.verdict === 'next_season') return { width: project.season.all_year ? '100%' : `${Math.max(1, this.x(project.season.last))}%`, background: '#b45309' };
            return null;
        },
        verdict(p) {
            if (p.state !== 'active') return { text: { draft: 'Draft', inactive: 'Inactive', closed: 'Closed' }[p.state] || p.state, color: '#4b5563', why: p.verdict === 'done' ? 'Goal reached' : `${projectHours(p.left)} left` };
            const ends = p.season && !p.season.all_year && p.season.now ? `season ends ${projectDate(p.season.last)}` : '';
            switch (p.verdict) {
                case 'done': return { text: 'Goal reached', color: '#166534', why: 'Still active in Target Scheduler' };
                case 'empty': return { text: 'No exposure plans', color: '#4b5563', why: '' };
                case 'never': return { text: 'Never high enough', color: '#b91c1c', why: 'With its horizon and offset' };
                case 'waiting': return { text: 'Out of season', color: '#4b5563', why: `Starts ${projectDate(p.season.first)}` };
                case 'this_season': return { text: 'Finishes this season', color: '#1e40af', why: [`About ${projectDate(p.finish)}`, ends].filter(Boolean).join(', ') };
                case 'next_season': return { text: 'Needs another season', color: '#92400e', why: [`${projectHours(p.short)} short`, ends].join(', ') };
                default: return { text: ends ? ends[0].toUpperCase() + ends.slice(1) : 'In season', color: '#374151', why: '' };
            }
        },
        nights(p) { return p.nights ? `needs ${p.nights} ${p.nights === 1 ? 'night' : 'nights'}` : ''; },
        plan(e) { return `${e.taken} of ${e.desired}` + (e.left ? `, ${e.left} left` : ''); },
        isMosaic(p) { return p.mosaic && p.targets.length > 1; },
        // All panels as one target, named by what their names have in common
        openMosaic(computer, project) {
            const names = project.targets.map(t => t.name), first = names[0];
            let n = 0;
            while (n < first.length && names.every(name => name[n] === first[n])) n++;
            const name = first.slice(0, n).replace(/[\s\-_(#]*(panel|pane|p)?[\s\-_(#]*$/i, '') || project.name;
            const mosaic = project.targets.map(({ ra, dec, rotation }) => ({ ra, dec, rotation })), { ra, dec } = mosaicAxes(mosaic);
            const { telescope, camera } = computer.profiles.find(p => p.name === project.profile) || {};
            this.$root.openPlanner({ key: null, name, ra, dec, mosaic, telescope, camera });
        },
        openPlanner(target) { this.$root.openPlanner({ key: null, name: target.name, ra: target.ra, dec: target.dec }); },
    },

    template: `
        <div class="projects">
            <div class="flex flex-wrap items-center gap-3 mb-5">
                <div style="flex: 1 1 300px"><h2 class="text-2xl font-bold text-gray-800">Projects</h2><p v-if="computers?.length" class="text-sm text-gray-600">{{ summary }}</p></div>
                <template v-if="computers?.length">
                    <dash-switch v-if="computers.length > 1" v-model="computer" :options="choices" label="Computer"></dash-switch>
                    <dash-switch v-model="which" :options="[['active', 'Active'], ['all', 'All states']]" label="Projects to show"></dash-switch>
                    <button type="button" class="dash-button" :disabled="reading" @click="refresh">{{ reading ? 'Reading…' : 'Refresh' }}</button>
                </template>
                <button v-if="on" type="button" class="dash-button primary" @click="importing = true">Import wish list</button>
            </div>
            <p v-if="error" role="alert" class="mb-4 text-red-700">{{ error }}</p>
            <p v-if="!computers && !error" class="text-gray-600">Loading…</p>
            <p v-if="!on" class="bg-white rounded-lg shadow-md p-5 text-gray-700">This page shows the projects of Target Scheduler in N.I.N.A. It's turned off. You can turn it on under Target Scheduler on the <a href="/?tab=configuration" class="underline" @click.exact.prevent="$root.changeTab('configuration')">Configuration page</a>.</p>
            <section v-else-if="computers && !computers.length" class="bg-white rounded-lg shadow-md p-5">
                <h3 class="text-lg font-bold text-gray-800">No computers yet</h3>
                <p class="mt-1 text-gray-600">Add the computers that run N.I.N.A. with Target Scheduler on the <a href="/?tab=configuration" class="underline" @click.exact.prevent="$root.changeTab('configuration')">Configuration page</a>, and turn on Target Scheduler's API in the preferences of the profile that you use.</p>
            </section>

            <template v-if="computers">
            <section v-for="c in shown" :key="c.id" class="bg-white rounded-lg shadow-md p-5 mb-5" :aria-label="c.name">
                <div class="flex flex-wrap gap-x-8 gap-y-3 mb-3 text-sm">
                    <div style="flex: 1 1 200px"><h3 class="text-lg font-bold text-gray-800">{{ c.name }}</h3><p class="text-gray-600">{{ read(c) }}</p>
                        <select v-if="c.profiles.length > 1" :value="c.profile?.name || ''" @change="profiles[c.id] = $event.target.value" class="dash-button small projects-profile" :aria-label="'Profile on ' + c.name">
                            <option value="">All profiles</option>
                            <option v-for="p in c.profiles" :key="p.name" :value="p.name">{{ p.name }}</option>
                        </select></div>
                    <div style="flex: 2 1 300px"><strong>Tonight</strong><p class="text-gray-600">{{ tonight(c) }}</p></div>
                    <div style="flex: 1 1 240px"><strong>Average pace</strong><p class="text-gray-600">{{ pace(c) }}</p></div>
                </div>
                <p v-if="c.error && c.read_at && !c.offline" class="project-caution">{{ c.error }} This is what it had when it was last read.</p>
                <p v-if="c.projects.length && horizonCaution(c)" class="project-caution" :class="{ quiet: c.horizon.apart?.minor && !c.horizon.apart.walls }">{{ horizonCaution(c) }} <button v-if="c.horizon.apart" type="button" class="link" :aria-expanded="overlays.includes(c.id)" @click="overlay(c)">{{ overlays.includes(c.id) ? 'Hide the chart' : 'Compare or import' }}</button></p>
                <horizon-overlay v-if="c.horizon.apart && overlays.includes(c.id)" :computer="c" @imported="imported(c, $event)"></horizon-overlay>

                <p v-if="!projects(c).length && c.read_at" class="text-sm text-gray-600">No active projects.</p>
                <template v-if="projects(c).length">
                <div class="project-row project-head" aria-hidden="true">
                    <span class="name">Project</span><span class="taken">Taken</span>
                    <span class="season months"><span v-for="m in months" :key="m.name" :style="{ flex: m.days + ' 1 0' }">{{ m.name }}</span></span>
                    <span class="verdict">This season</span>
                </div>
                <div v-for="p in projects(c)" :key="p.id" class="project">
                    <div class="project-row">
                        <button type="button" class="name" :aria-expanded="open.includes(p.id)" @click="toggle(p)">
                            <span class="arrow" aria-hidden="true">{{ open.includes(p.id) ? '▾' : '▸' }}</span>
                            <span><strong>{{ p.name }}</strong><span v-if="p.cautions.length" class="project-mark">Check horizon</span><small>{{ gear(c, p) }}<template v-if="isMosaic(p)"> · {{ p.targets.length }} panels</template></small></span>
                        </button>
                        <div class="taken"><div class="project-bar"><i :style="{ width: percent(p.taken, p.goal) }"></i></div><small>{{ projectHours(p.taken) }} of {{ projectHours(p.goal) }}<template v-if="nights(p)">, {{ nights(p) }}</template></small></div>
                        <div class="season" aria-hidden="true"><i v-if="seasonBar(p)" class="open" :style="seasonBar(p)"></i><i v-if="p.state === 'active' && needBar(p)" class="need" :style="needBar(p)"></i></div>
                        <div class="verdict"><strong :style="{ color: verdict(p).color }">{{ verdict(p).text }}</strong><span v-if="p.closing" class="project-mark">Closing soon</span><small>{{ verdict(p).why }}</small></div>
                    </div>
                    <div v-if="open.includes(p.id)" class="project-detail">
                        <p v-if="isMosaic(p)" class="mb-3"><button type="button" class="link" @click="openMosaic(c, p)">Open the whole mosaic in Planner</button></p>
                        <p v-for="caution in p.cautions" :key="caution" class="project-caution">{{ caution }}</p>
                        <div v-for="t in p.targets" :key="t.name" class="project-target">
                            <p class="flex flex-wrap gap-x-4"><strong class="mr-auto">{{ t.name }}<span v-if="!t.active" class="font-normal text-gray-600"> (turned off)</span></strong><button type="button" class="link" :aria-label="'Open ' + t.name + ' in Planner'" @click="openPlanner(t)">{{ isMosaic(p) ? 'Open this panel' : 'Open in Planner' }}</button></p>
                            <div v-for="(e, i) in t.plans" :key="i" class="project-plan">
                                <span class="template">{{ e.template }}</span><span class="exposure">{{ e.filter }}, {{ e.exposure }} s</span>
                                <span class="project-bar"><i :style="{ width: percent(e.taken, e.desired) }"></i></span><span class="count">{{ plan(e) }}</span>
                            </div>
                            <p v-if="!t.plans.length" class="text-gray-600">No exposure plans.</p>
                        </div>
                    </div>
                </div>
                </template>
            </section>
            <p v-if="shown.some(c => c.read_at)" class="text-sm text-gray-600 max-w-4xl">Light blue is the season that's left, with the horizon and offset of each project. The darker bar is when a project should be finished at the average pace of the last 120 days. All profiles of a computer share its nights: a higher priority goes first, and then the project whose season ends first. Nights are counted as if it was the only project. Taken frames count before Target Scheduler has graded them.</p>
            </template>

            <import-wish-list v-if="importing" :computers="computers" :computer="computer" :profile="shown.find(c => c.name === computer)?.profile" @close="importing = false"></import-wish-list>
        </div>
    `,
};

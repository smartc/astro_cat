/**
 * Settings and exposure plans for new projects of Target Scheduler: the defaults of a profile, and the
 * fields to change them. Used by the import of a wish list and on the Configuration page.
 */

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


/** What a profile of Target Scheduler has, and the defaults for it. Those that aren't saved are what most of its projects have. */
const profileDefaults = (projects, saved) => {
    const most = (values) => {
        const counts = new Map();
        values.forEach(v => counts.set(v, (counts.get(v) || 0) + 1));
        return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    };
    // The filter and exposure template for each letter, the most used if there are more
    const found = {};
    projects.forEach(project => project.targets.forEach(t => t.plans.forEach(p => {
        const letter = projectFilter(p.filter);
        if (letter) (found[letter] ??= []).push(JSON.stringify([p.filter, p.template]));
    })));
    const filters = Object.fromEntries(Object.entries(found).map(([letter, all]) => {
        const [name, template] = JSON.parse(most(all));
        return [letter, { name, template }];
    }));
    return {
        filters,
        // Only those that the profile has all of the filters for
        kinds: Object.keys(PROJECT_PLANS).filter(kind => Object.keys(PROJECT_PLANS[kind].filters).every(letter => filters[letter])),
        settings: Object.fromEntries(Object.keys(PROJECT_SETTINGS).map(key => [key, saved.project?.[key] ?? most(projects.map(p => p.settings[key]))])),
        plans: { ...usualPlans(), ...saved.plans },
    };
};
const settingsText = (s) => {
    const say = (key) => projectSetting(key, s[key]);
    return [`${say('priority')} priority`, `at least ${say('minimum_time')}`, s.horizon ? `horizon + ${say('offset')}` : 'no custom horizon', `dither every ${s.dither}`, `filter switch ${s.filter_switch}`].join(', ');
};

/** Changes the settings that it's given. */
const ProjectSettingsFields = {
    props: { settings: Object },
    data: () => ({ PROJECT_SETTINGS }),
    template: `
        <div class="grid sm:grid-cols-2 gap-3">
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
    `,
};

/** Changes the exposure plans that it's given, which are broadband or narrowband ones. */
const ExposurePlanFields = {
    props: { kind: String, plans: Array, filters: Object },

    methods: {
        seconds() { return PROJECT_PLANS[this.kind].seconds; },
        free(filter) { return this.seconds().filter(s => !filter.lines.some(l => l.seconds === s)); },
        add(filter) { filter.lines.push({ seconds: this.free(filter).at(-1), count: filter.lines[0].count }); },
    },

    template: `
        <div>
            <div v-for="f in plans" :key="f.letter" class="import-filter">
                <label class="add-choice"><input v-model="f.on" type="checkbox">{{ filters[f.letter].name }}</label>
                <div v-if="f.on">
                    <div v-for="(line, i) in f.lines" :key="i" class="import-line">
                        <input v-model.number="line.count" type="number" min="1" max="9999" required :aria-label="'Exposures with ' + filters[f.letter].name" class="border border-gray-300 rounded px-2 py-1">
                        ×
                        <select v-model="line.seconds" :aria-label="'Length with ' + filters[f.letter].name" class="border border-gray-300 rounded px-2 py-1"><option v-for="s in seconds()" :key="s" :value="s" :disabled="s !== line.seconds && !free(f).includes(s)">{{ s }} s</option></select>
                        <button v-if="f.lines.length > 1" type="button" class="underline" @click="f.lines.splice(i, 1)">Remove</button>
                        <button v-if="i === f.lines.length - 1 && free(f).length" type="button" class="underline" @click="add(f)">Add a length</button>
                    </div>
                </div>
            </div>
        </div>
    `,
};

/** The defaults of each profile, on the Configuration page. */
const ProfileDefaults = {
    components: { 'project-settings-fields': ProjectSettingsFields, 'exposure-plan-fields': ExposurePlanFields },
    props: { computers: Array },
    data: () => ({ open: null, settings: null, plans: null, saving: false, error: '' }),

    computed: {
        rigs() {
            return this.computers.flatMap(c => c.profiles.map(profile => {
                const projects = c.projects.filter(p => p.profile === profile.name);
                return { profile, name: `${c.name} · ${profile.name}`, projects, ...profileDefaults(projects, profile.defaults) };
            })).filter(r => r.projects.length);
        },
    },

    methods: {
        settingsText,
        edit(rig) {
            this.error = '';
            this.settings = { ...rig.settings };
            this.plans = JSON.parse(JSON.stringify(rig.plans));
            this.open = rig.profile.id;
        },
        saved: ({ defaults }) => Object.keys(defaults).length > 0,
        async run({ profile }, action) {
            this.saving = true;
            this.error = '';
            try {
                profile.defaults = (await action()).data;
                this.open = null;
            } catch (e) {
                this.error = 'The defaults could not be saved. Check the numbers.';
            } finally {
                this.saving = false;
            }
        },
        save(rig) {
            const plans = Object.fromEntries(rig.kinds.map(kind => [kind, this.plans[kind]]));
            this.run(rig, () => ApiService.projects.saveDefaults({ profile: rig.profile.id, project: this.settings, plans }));
        },
        forget(rig) { this.run(rig, () => ApiService.projects.forgetDefaults(rig.profile.id)); },
    },

    template: `
        <div v-if="rigs.length" class="mt-5 text-sm">
            <h3 class="font-bold">Defaults for new projects</h3>
            <p class="text-gray-600">For the import of a wish list. Until you save your own, they are what most projects of the profile have.</p>
            <ul>
                <li v-for="r in rigs" :key="r.profile.id" class="py-2 border-b border-gray-100">
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span class="mr-auto"><strong>{{ r.name }}</strong> <span class="text-gray-600">{{ settingsText(r.settings) }}</span></span>
                        <button v-if="open !== r.profile.id" type="button" class="link" :aria-label="'Edit the defaults of ' + r.name" @click="edit(r)">Edit</button>
                    </div>
                    <form v-if="open === r.profile.id" class="mt-3 max-w-2xl" @submit.prevent="save(r)">
                        <project-settings-fields :settings="settings"></project-settings-fields>
                        <template v-for="kind in r.kinds" :key="kind">
                            <h4 class="font-semibold mt-4">{{ kind }}</h4>
                            <exposure-plan-fields :kind="kind" :plans="plans[kind]" :filters="r.filters"></exposure-plan-fields>
                        </template>
                        <p v-if="error" role="alert" class="mt-3 text-red-700">{{ error }}</p>
                        <div class="flex flex-wrap items-center gap-3 mt-4">
                            <button type="submit" class="dash-button primary" :disabled="saving">{{ saving ? 'Saving…' : 'Save' }}</button>
                            <button type="button" class="dash-button" @click="open = null">Cancel</button>
                            <button v-if="saved(r.profile)" type="button" class="link" :disabled="saving" @click="forget(r)">Use what most projects have</button>
                        </div>
                    </form>
                </li>
            </ul>
        </div>
    `,
};

/**
 * The import of a wish list, for Target Scheduler.
 */

const PROJECT_IMPORT = 'fitscat_project_import';  // what was chosen for each profile, kept in the browser

/**
 * Chooses targets of a wish list, and makes the file that Target Scheduler imports.
 * Target Scheduler can copy a project with its settings, and its import can copy the exposure plans
 * of a target that is there already. So this finds the ones to copy, and lists the steps.
 */
const ImportWishList = {
    components: { 'project-settings-fields': ProjectSettingsFields, 'exposure-plan-fields': ExposurePlanFields },
    props: { computers: Array },
    emits: ['close'],
    data: () => ({ left: [], failed: '', done: false, rig: null, source: null, kind: null, plan: null, title: null, mixes: usualPlans(), settings: null, saving: false, projectHours }),

    computed: {
        list: () => WishLists.list,
        listed: () => WishLists.listed,
        chosen() { return this.listed.filter(w => !this.left.includes(w.id)); },

        // One for each profile of each computer
        rigs() {
            return this.computers.flatMap(c => c.profiles.map(p => ({
                key: `${c.id} ${p.name}`, computer: c, profile: p, name: `${c.name} · ${p.name}`, projects: c.projects.filter(o => o.profile === p.name),
            }))).filter(r => r.projects.length);
        },
        // The one of the list, or else the one with its camera and telescope
        usualRig() {
            const like = (r) => this.listed.filter(w => w.camera === r.profile.camera).length * 2 + this.listed.filter(w => w.telescope === r.profile.telescope).length;
            if (this.list.profile) return this.rigs.find(r => r.profile.id === this.list.profile);
            return [...this.rigs].sort((a, b) => like(b) - like(a) || b.profile.in_use - a.profile.in_use)[0];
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
        usual() { return profileDefaults(this.at.projects, this.at.profile.defaults); },
        defaults() { return this.usual.settings; },
        defaultPlans() { return this.usual.plans; },
        filters() { return this.usual.filters; },
        // "like" takes the plans of a target as they are
        kinds() { return this.usual.kinds; },
        newSettings() { return JSON.stringify(this.settings) !== JSON.stringify(Object.fromEntries(Object.keys(this.settings).map(k => [k, this.defaults[k]]))); },
        newPlans() { return this.how !== 'like' && JSON.stringify(this.mixes[this.how]) !== JSON.stringify(this.defaultPlans[this.how]); },
        settingsText() { return settingsText(this.settings); },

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
            return one ? one.target.common || one.name : this.list.name;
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

    mounted() { this.$refs.close.focus(); },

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
                <h3 id="import-title" class="text-lg font-bold px-5 py-4 border-b">Import {{ list.name }}</h3>
                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <template v-if="listed.length">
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
                                    <project-settings-fields :settings="settings" class="mt-2"></project-settings-fields>
                                    <button v-if="newSettings" type="button" class="underline mt-2" :disabled="saving" @click="saveDefaults({ project: settings })">Save as the defaults of this profile</button>
                                </details>
                                <label v-if="kinds.length" class="block sm:col-span-2">Exposure plans
                                    <select :value="how" @change="kind = $event.target.value" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1"><option v-for="k in kinds" :key="k" :value="k">{{ k }}</option><option value="like">Like another target</option></select>
                                </label>
                                <div v-if="how !== 'like'" class="sm:col-span-2 import-plans">
                                    <exposure-plan-fields :key="how" :kind="how" :plans="mixes[how]" :filters="filters"></exposure-plan-fields>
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

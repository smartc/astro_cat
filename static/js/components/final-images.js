/**
 * The final images of a processing set: what was done to each, and its details for AstroBin.
 */

const FinalImages = {
    props: { setId: { type: String, required: true } },

    emits: ['loaded'],

    components: { 'dash-picture': DashPicture },

    data: () => ({ images: null, error: '', copied: '', manual: { name: '', text: '' }, saving: '' }),

    template: `
        <section v-if="error || images?.length" class="bg-white border border-gray-200 rounded-lg p-4 mb-6">
            <h3 class="font-semibold text-gray-800">Final Images</h3>
            <p v-if="error" role="alert" class="mt-2 text-red-800">{{ error }}</p>
            <article v-for="image in images" :key="image.name" class="final-image">
                <dash-picture :src="$root.thumbnail.finalImage(setId, image.file)" alt="" class="final-image-picture"></dash-picture>
                <div class="min-w-0">
                    <h4 class="font-semibold break-words">{{ image.name }}</h4>
                    <p class="text-sm text-gray-600">{{ image.finished_at ? 'Finished' : 'Saved' }} {{ time(image) }}<template v-if="image.project">, {{ image.project }}</template></p>
                    <div class="flex flex-wrap gap-2 mt-3">
                        <button v-if="chosen(image).length" type="button" class="dash-button small primary" @click="copyCsv(image, $event)">{{ copied === image.name + '/csv' ? 'Copied' : 'Copy acquisition CSV' }}</button>
                        <button v-if="image.description" type="button" class="dash-button small" @click="copy(image, image.name, image.description, $event.currentTarget)">{{ copied === image.name ? 'Copied' : 'Copy AstroBin description' }}</button>
                    </div>
                    <label v-if="manual.name === image.name" class="block text-sm mt-3">Your browser didn't allow copying. Copy the text from here:
                        <textarea readonly rows="5" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1 font-mono text-xs" :value="manual.text" @focus="$event.target.select()"></textarea>
                    </label>

                    <label v-if="image.views.length" class="block text-sm mt-3">
                        <span class="text-gray-600">{{ image.steps.length ? 'Made from' : 'This file has no processing history. Which image in the project is it?' }}</span>
                        <select class="block border border-gray-300 rounded px-3 py-2 mt-1" style="max-width: 100%;" :disabled="!!saving" :value="image.view || ''" @change="save(image, { view: $event.target.value })">
                            <option value="">Not chosen</option>
                            <option v-for="view in image.views" :key="view" :value="view">{{ view.replace('/', ': ') }}</option>
                        </select>
                    </label>
                    <p v-else-if="!image.steps.length" class="text-sm text-gray-600 mt-3">No processing history found.</p>

                    <details v-if="image.steps.length" class="mt-3 text-sm">
                        <summary class="cursor-pointer font-medium">Processing</summary>
                        <p v-if="image.description" class="mt-2">{{ image.description }}</p>
                        <p v-if="image.incomplete" class="mt-2 text-amber-900">The steps of some images it was made from aren't known, so this leaves them out. Check the description before you use it.</p>
                        <p v-if="image.input" class="mt-2 text-gray-600">Input: {{ image.input }}</p>
                        <ul class="final-image-steps"><li v-for="(step, i) in image.steps" :key="i">{{ step }}</li></ul>
                    </details>

                    <p v-if="uncounted(image)" class="text-sm text-amber-900 mt-3">AstroCat doesn't know which frames were stacked, so the CSV counts all {{ uncounted(image).toLocaleString() }} frames of {{ uncountedGroups(image) }}. If some were left out, correct the numbers in AstroBin.</p>
                    <p v-if="leftOut(image)" class="text-sm text-gray-600 mt-3">{{ leftOut(image) }}</p>

                    <details class="mt-3 text-sm">
                        <summary class="cursor-pointer font-medium">{{ guessed(image) ? 'Suggested for the CSV, please check' : 'In the CSV' }}: {{ summary(image) }}</summary>
                        <p class="mt-2 text-gray-600">{{ reasons[image.exposures[0]?.reason] }} {{ sources(image) }}</p>
                        <label v-for="group in image.exposures" :key="group.id" class="flex items-center gap-3 py-1">
                            <input type="checkbox" class="w-5 h-5 flex-shrink-0" :checked="group.chosen" :disabled="!!saving" @change="toggle(image, group, $event.target.checked)">
                            <span>{{ several(image) ? group.object + ', ' : '' }}{{ group.filter }}, {{ group.exposure }} s, {{ group.used ? group.used + ' of ' + group.frames : group.frames }} frames</span>
                        </label>
                        <button v-if="image.exposures[0]?.reason === 'chosen'" type="button" class="dash-button small mt-2" :disabled="!!saving" @click="save(image, { exposures: null })">Undo my choice</button>
                        <label class="flex flex-wrap items-center gap-2 mt-3">Bortle class
                            <select class="border border-gray-300 rounded px-2 py-1" :disabled="!!saving" :value="image.bortle || ''" @change="save(image, { bortle: Number($event.target.value) || null })">
                                <option value="">Leave out</option>
                                <option v-for="n in 9" :key="n" :value="n">{{ n }}</option>
                            </select>
                        </label>
                    </details>
                    <p v-if="missing(image).length" class="text-sm text-amber-900 mt-3">No AstroBin ID for {{ missing(image).join(', ') }}. The CSV leaves the filter empty there. You can add the ID under Equipment, Filters.</p>
                </div>
            </article>
        </section>
    `,

    created() {
        this.reasons = {
            frames: 'The frames that PixInsight stacked, from the project or the image itself.',
            masters: 'Suggested from the masters in the project. Untick what you did not use.',
            name: 'Suggested from the file name. Untick what you did not use.',
            all: 'Everything in the set. Untick what you did not use for this image.',
            chosen: 'Your choice.',
        };
    },

    watch: {
        setId: { immediate: true, handler() { this.images = null; this.load(); } },
        images(images) { this.$emit('loaded', images); },
    },

    methods: {
        time(image) { return new Date(image.finished_at || image.modified * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); },
        chosen: (image) => image.exposures.filter(g => g.chosen),
        guessed: (image) => ['name', 'all'].includes(image.exposures[0]?.reason),
        uncountedOf(image) { return this.chosen(image).filter(g => !g.source); },
        uncounted(image) { return this.uncountedOf(image).reduce((sum, g) => sum + g.frames, 0); },
        uncountedGroups(image) { return this.uncountedOf(image).map(g => `${this.several(image) ? g.object + ', ' : ''}${g.filter} ${g.exposure} s`).join('; '); },

        // Where the number of frames comes from, if not from the image's own history
        sources(image) {
            const from = {
                image: 'another version of this image, made from the same stacks',
                masters: "the masters in the set's folder",
                log: "WBPP's log",
            };
            const used = [...new Set(this.chosen(image).map(g => from[g.source]).filter(Boolean))];
            return used.length ? `The number of frames is from ${used.join(' and ')}.` : '';
        },

        // Such as "5 of 450 frames left out: 4 registration failed, 1 weight below the minimum"
        leftOut(image) {
            const groups = this.chosen(image).filter(g => g.source);
            const count = {};
            groups.forEach(g => Object.entries(g.left_out).forEach(([reason, n]) => { count[reason] = (count[reason] || 0) + n; }));
            const reasons = Object.entries(count).sort((a, b) => b[1] - a[1]);
            if (!reasons.length) return '';
            const all = groups.reduce((sum, g) => sum + g.frames, 0);
            const left = all - groups.reduce((sum, g) => sum + g.used, 0);
            const other = left - reasons.reduce((sum, [, n]) => sum + n, 0);
            if (other > 0) reasons.push(['not in the log', other]);
            return `${left.toLocaleString()} of ${all.toLocaleString()} frames left out by WBPP: ${reasons.map(([reason, n]) => `${n} ${reason}`).join(', ')}`;
        },

        several: (image) => new Set(image.exposures.map(g => g.object)).size > 1,

        missing(image) {
            return [...new Set(this.chosen(image).filter(g => !g.astrobin_id && !g.no_filter).map(g => g.filter))];
        },

        summary(image) {
            const chosen = this.chosen(image);
            if (!chosen.length) return 'nothing chosen';
            const frames = (g) => g.used || g.frames;
            const count = chosen.reduce((sum, g) => sum + frames(g), 0);
            const hours = chosen.reduce((sum, g) => sum + frames(g) * g.exposure, 0) / 3600;
            return `${count.toLocaleString()} ${count === 1 ? 'frame' : 'frames'}, ${hours.toFixed(1)} hours`;
        },

        async load() {
            const setId = this.setId;
            try {
                const { data } = await ApiService.finalImages.getAll(setId);
                if (this.setId === setId) Object.assign(this, { images: data.images, error: '' });
            } catch (e) {
                console.error('Error loading the final images:', e);
                if (this.setId === setId) this.error = 'The final images could not be loaded.';
            }
        },

        async save(image, values) {
            this.saving = image.name;
            try {
                await ApiService.finalImages.save(this.setId, image.name, values);
                await this.load();
            } catch (e) {
                const detail = e.response?.data?.detail;
                this.error = typeof detail === 'string' ? detail : 'The change could not be saved.';
            } finally {
                this.saving = '';
            }
        },

        toggle(image, group, chosen) {
            const ids = this.chosen(image).map(g => g.id).filter(id => id !== group.id);
            return this.save(image, { exposures: chosen ? [...ids, group.id] : ids });
        },

        async copy(image, key, text, button) {
            this.manual = { name: '', text: '' };
            try {
                await copyText(text, button);
                this.copied = key;
                setTimeout(() => { this.copied = ''; }, 2000);
            } catch (e) {
                this.manual = { name: image.name, text };
            }
        },

        async copyCsv(image, event) {
            const button = event.currentTarget;
            let text;
            try {
                text = (await ApiService.finalImages.acquisition(this.setId, image.name)).data;
            } catch (e) {
                console.error('Error loading the acquisition CSV:', e);
                this.error = 'The acquisition CSV could not be made.';
                return;
            }
            this.error = '';
            await this.copy(image, `${image.name}/csv`, text, button);
        },
    },
};

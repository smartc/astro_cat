/**
 * The page of one processing set
 */

// As named in the set's details, and in sentences
const CALIBRATION = [['bias', 'bias frames'], ['darks', 'darks'], ['flats', 'flats']];

const ProcessingSetPage = {
    template: `
        <div data-dialog>
            <div class="session-bar">
                <div class="session-bar-title">
                    <p class="text-sm text-gray-600">Processing Set</p>
                    <h2 class="text-xl font-bold">{{ title }}</h2>
                    <p v-if="shownId" class="text-sm">
                        <code @click="copySessionIdToClipboard" class="copy-code" title="Click to copy the ID">{{ shownId }}</code>
                    </p>
                    <p v-if="currentSessionDetails && webdavStatus?.running && nativeFilePath" class="mt-1 text-sm">
                        <span class="text-gray-600 mr-1">Folder</span>
                        <code @click="copyPathToClipboard" class="copy-code break-all" title="Click to copy the folder">{{ nativeFilePath }}</code>
                    </p>
                </div>
                <div class="session-bar-buttons">
                    <span v-if="index >= 0" class="text-sm text-gray-600 whitespace-nowrap">{{ index + 1 }} of {{ $root.ids.length }}</span>
                    <button type="button" data-dialog-prev class="dash-button" :disabled="index < 1" @click="$root.goTo($root.ids[index - 1])">← Previous</button>
                    <button type="button" data-dialog-next class="dash-button" :disabled="index < 0 || index >= $root.ids.length - 1" @click="$root.goTo($root.ids[index + 1])">Next →</button>
                    <button v-if="currentSessionDetails && webdavStatus?.running" type="button" class="dash-button" @click="openFileBrowser">Browse Files</button>
                </div>
            </div>

            <div class="bg-white rounded-lg shadow p-6">
                    <!-- Loading State -->
                    <div v-if="sessionDetailsLoading" class="flex justify-center items-center py-12">
                        <div class="spinner"></div>
                        <span class="ml-3 text-gray-600">Loading set details...</span>
                    </div>
                    
                    <p v-else-if="deleted" class="py-8 text-center text-gray-600">This processing set was deleted. <a href="/?tab=processing-sessions" :target="SessionPages.mainTab" class="text-blue-600 hover:underline">All processing sets</a></p>
                    <p v-else-if="loadError" class="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700" role="alert">{{ loadError }}</p>

                    <div v-else-if="currentSessionDetails">
                        <!-- Session-Level Summary -->
                        <div class="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-lg p-6 border border-blue-200 mb-6">
                            <div class="flex flex-wrap justify-between items-start gap-3 mb-4">
                                <div class="flex items-start gap-4">
                                    <div v-if="picture" class="flex-shrink-0 text-center" style="width: 112px">
                                        <dash-picture class="rounded" :src="$root.thumbnail.processingSession(currentSessionDetails.id)" alt="This set's card image"></dash-picture>
                                        <button v-if="canChange" type="button" class="text-xs text-gray-600 underline hover:text-gray-900" aria-label="Change the card image" :aria-expanded="choosingImage" @click="choosingImage = !choosingImage">{{ choosingImage ? 'Done' : 'Change' }}</button>
                                    </div>
                                    <h3 class="text-xl font-bold text-blue-900">Set Summary</h3>
                                </div>
                                <div class="flex flex-wrap items-start gap-4">
                                    <!-- Action Buttons -->
                                    <div class="flex flex-col space-y-2">
                                        <button @click="openMarkdownEditor" class="btn btn-green text-sm">
                                            📝 Edit Notes
                                        </button>
                                        <button @click="findMatching" class="btn btn-green text-sm">
                                            🔭 Find Matching Frames
                                        </button>
                                        <button @click="findCalibrationFromDetails" class="btn btn-green text-sm">
                                            🔍 Find Calibration
                                        </button>
                                        <button @click="openCalibrationScoring" class="btn btn-blue text-sm">
                                            📊 Calibration Scoring
                                        </button>
                                        <button v-if="currentSessionDetails.can_group_flats" @click="groupFlats" class="btn btn-blue text-sm"
                                                title="Put each light in a folder with its flats, for WBPP's FLATSET grouping keyword">
                                            🗂️ Group by Flats
                                        </button>
                                    </div>
                                    
                                    <!-- S3 Backup Status Badges -->
                                    <div class="flex flex-col space-y-2">
                                        <!-- Intermediate Files Backup Status -->
                                        <div v-if="s3BackupError" 
                                             class="px-3 py-1 bg-red-50 text-red-600 rounded-lg flex items-center space-x-2 text-xs" 
                                             title="Error checking backup status">
                                            <svg class="w-4 h-4 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
                                            </svg>
                                            <span class="font-medium">Backup Error</span>
                                        </div>
                                        <div v-else-if="s3BackupEnabled === false" 
                                             class="px-3 py-1 bg-gray-100 text-gray-500 rounded-lg flex items-center space-x-2 cursor-not-allowed text-xs" 
                                             title="S3 Backup is disabled">
                                            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/>
                                            </svg>
                                            <span class="font-medium">Backup Disabled</span>
                                        </div>
                                        <div v-else-if="loadingBackupStatus" 
                                             class="px-3 py-1 bg-gray-100 rounded-lg flex items-center space-x-2 text-xs">
                                            <div class="spinner-small"></div>
                                            <span class="text-gray-600">Checking...</span>
                                        </div>
                                        <template v-else-if="backupStatus">
                                            <template v-for="kind in ['intermediate', 'final']" :key="kind">
                                                <template v-if="backupStatus[kind].total_files > 0">
                                                    <div v-if="backupStatus[kind].is_complete"
                                                         class="px-3 py-1 bg-green-100 text-green-800 rounded-lg flex items-center space-x-2 text-xs"
                                                         :title="backedUp(kind)">
                                                        <svg class="w-4 h-4 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/>
                                                        </svg>
                                                        <span class="font-medium">{{ kindLabel(kind) }} Backed Up</span>
                                                    </div>
                                                    <button v-else type="button" @click="backupFiles(kind)" :disabled="!!backingUp"
                                                            class="px-3 py-1 rounded-lg flex items-center space-x-2 transition-colors text-xs text-left"
                                                            :class="backupStatus[kind].backed_up_files ? 'bg-orange-100 hover:bg-orange-200 text-orange-800' : 'bg-yellow-50 hover:bg-yellow-100 text-yellow-800'"
                                                            :title="backedUp(kind)">
                                                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"/>
                                                        </svg>
                                                        <span v-if="backingUp === kind" class="font-medium">Backing up...</span>
                                                        <span v-else-if="backupStatus[kind].backed_up_files" class="font-medium">Finish {{ kindLabel(kind) }} Backup ({{ backupStatus[kind].backup_percentage.toFixed(0) }}%)</span>
                                                        <span v-else class="font-medium">Backup {{ kindLabel(kind) }}</span>
                                                    </button>
                                                </template>
                                            </template>
                                        </template>
                                    </div>
                                </div>
                            </div>

                            <!-- Choosing the card image -->
                            <div v-if="choosingImage && finalImages" class="bg-white border border-gray-200 rounded-lg p-4 mb-6">
                                <div class="flex flex-wrap items-center justify-between gap-3">
                                    <h3 class="font-semibold text-gray-800">Choose the image for this set</h3>
                                    <button v-if="finalImages.chosen" type="button" class="dash-button small" @click="chooseImage(null)">Always use the newest</button>
                                </div>
                                <div class="picture-choices mt-4">
                                    <button v-for="image in finalImages.images" :key="image.file" type="button" class="picture-choice" :aria-pressed="image.file === finalImages.shown" @click="chooseImage(image.file)">
                                        <dash-picture :src="$root.thumbnail.finalImage(currentSessionDetails.id, image.file)" alt=""></dash-picture>
                                        <span class="block text-xs p-2 break-words">{{ image.file }}<br><span class="text-gray-600">{{ new Date(image.modified).toLocaleDateString() }}</span></span>
                                    </button>
                                </div>
                            </div>

                            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Name</p>
                                    <p class="text-lg font-semibold text-gray-900">
                                        {{ currentSessionDetails?.name || 'N/A' }}
                                    </p>
                                    <div v-if="currentSessionDetails?.adopted" class="mt-1 flex items-center gap-2">
                                        <span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800"
                                              title="Adopted sets are kept even though they have no files in the catalog">
                                            Legacy (adopted)
                                        </span>
                                        <button @click="setAdopted(false)"
                                                class="text-xs text-gray-500 hover:text-gray-700 underline">
                                            Un-adopt
                                        </button>
                                    </div>
                                </div>
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Status</p>
                                    <div class="relative inline-block">
                                        <select
                                            v-model="currentSessionDetails.status"
                                            @change="updateStatusDropdown"
                                            class="appearance-none pl-3 pr-8 py-1 rounded-full text-sm font-semibold border cursor-pointer focus:ring-2 focus:ring-blue-400 focus:outline-none"
                                            :class="getProcessingStatusClass(currentSessionDetails.status)"
                                        >
                                            <option value="not_started">Not Started</option>
                                            <option value="in_progress">In Progress</option>
                                            <option value="complete">Complete</option>
                                        </select>
                                        <svg class="w-4 h-4 absolute right-2 top-1/2 transform -translate-y-1/2 pointer-events-none text-gray-500"
                                             fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>
                                        </svg>
                                    </div>
                                </div>
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Created</p>
                                    <p class="text-lg font-semibold text-gray-900">
                                        {{ formatDate(currentSessionDetails?.created_at) }}
                                    </p>
                                </div>
                                <div class="md:col-span-2 lg:col-span-3">
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">AstroBin</p>
                                    <!-- Without a link there is nothing to cancel, so Escape closes the window as usual -->
                                    <form v-if="astrobinInput !== null" class="flex flex-wrap gap-2 mt-1" @submit.prevent="saveAstrobinUrl"
                                          @keydown.esc="currentSessionDetails.astrobin_url && ($event.stopPropagation(), astrobinInput = null)">
                                        <input ref="astrobin" v-model="astrobinInput" type="text" inputmode="url" aria-label="AstroBin address" placeholder="https://www.astrobin.com/…"
                                               class="flex-1 border border-gray-300 rounded px-3 py-1" style="min-width: 9rem; max-width: 26rem">
                                        <button type="submit" class="dash-button small primary" :disabled="!astrobinInput.trim() && !currentSessionDetails.astrobin_url">Save</button>
                                        <button v-if="currentSessionDetails.astrobin_url" type="button" class="dash-button small" @click="astrobinInput = null">Cancel</button>
                                    </form>
                                    <p v-else>
                                        <a v-if="/^https?:/.test(currentSessionDetails.astrobin_url)" :href="currentSessionDetails.astrobin_url" target="_blank" rel="noopener"
                                           class="text-blue-600 hover:underline break-all mr-3">{{ currentSessionDetails.astrobin_url }}</a>
                                        <button type="button" class="text-sm text-gray-600 underline" @click="editAstrobinUrl">Edit</button>
                                    </p>
                                </div>
                            </div>

                            <!-- Statistics Cards -->
                            <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-blue-600">{{ currentSessionDetails.lights || 0 }}</div>
                                    <div class="text-xs text-gray-600">Light Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-gray-600">{{ currentSessionDetails.darks || 0 }}</div>
                                    <div class="text-xs text-gray-600">Dark Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-yellow-600">{{ currentSessionDetails.flats || 0 }}</div>
                                    <div class="text-xs text-gray-600">Flat Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-purple-600">{{ currentSessionDetails.bias || 0 }}</div>
                                    <div class="text-xs text-gray-600">Bias Frames</div>
                                </div>
                            </div>
                        </div>

                        <!-- Picture, and where it points -->
                        <div v-if="picture" class="bg-white border border-gray-200 rounded-lg p-4 mb-6">
                            <sky-picture v-if="picture.sky" :sky="picture.sky" :src="largePicture" :alt="pictureName">
                                <template #links><span class="planner-links picture-links">
                                    <a v-if="currentSessionDetails.target" :href="AstroBin.search(currentSessionDetails.target)" target="_blank" rel="noopener">Search AstroBin</a>
                                    <a :href="aladin" target="_blank" rel="noopener">Open in Aladin</a>
                                </span></template>
                            </sky-picture>
                            <template v-else>
                                <img v-if="!pictureFailed" class="block mx-auto rounded-lg" style="max-width: 100%; max-height: 70vh; min-height: 120px; background: #0b1020" :src="largePicture" :alt="pictureName" @error="pictureFailed = true">
                                <p v-else class="text-sm text-gray-600">This picture can't be shown.</p>
                                <p v-if="currentSessionDetails.target" class="planner-links mt-3 text-sm text-right"><a :href="AstroBin.search(currentSessionDetails.target)" target="_blank" rel="noopener">Search AstroBin</a></p>
                            </template>
                            <p class="text-sm text-gray-600 mt-2 break-words">{{ pictureName }}</p>
                            <div v-if="picture.can_save || saving" class="flex flex-wrap items-center gap-3 mt-2 text-sm text-gray-600">
                                <button v-if="picture.can_save" type="button" class="dash-button small" :disabled="savingNow" @click="saveSolution">Save position in the XISF file</button>
                                <span role="status">{{ savingText }}</span>
                            </div>
                        </div>

                        <!-- How the lights are framed, and which imaging sessions they are from -->
                        <div v-if="framing && (framing.framings.length || framing.unplaced)" class="bg-white border border-gray-200 rounded-lg p-4 mb-6">
                            <session-sky v-if="framing.framings.length" :key="'sky' + currentSessionDetails.id" class="mb-6" kind="processing-set" :id="currentSessionDetails.id" link-elsewhere @planner="planner = $event"></session-sky>
                            <sky-framings :key="currentSessionDetails.id" :framings="framing.framings" :map="framing.map" :unplaced="framing.unplaced" :busy="removing" @remove="removeLights">
                                <template #link><a v-if="planner" :href="planner" :target="SessionPages.mainTab">Open in Planner</a></template>
                            </sky-framings>
                        </div>

                        <matching-frames ref="matching" :key="'match' + currentSessionDetails.id" :set-id="currentSessionDetails.id" class="bg-white border border-gray-200 rounded-lg p-4 mb-6" @added="lightsAdded" @calibration="findCalibrationFromDetails"></matching-frames>

                        <final-images :set-id="currentSessionDetails.id" @loaded="historyImages = $event"></final-images>

                        <!-- Notes -->
                        <div v-if="currentSessionDetails.notes" class="bg-yellow-50 p-4 rounded-lg border border-yellow-200 mb-6">
                            <h4 class="font-semibold text-yellow-800 mb-2">Notes</h4>
                            <p class="text-sm text-yellow-700 whitespace-pre-wrap">{{ currentSessionDetails.notes }}</p>
                        </div>

                        <quality-removal ref="qualityRemoval" :set-id="currentSessionDetails.id" :busy="removing" @remove="removeByQuality"></quality-removal>

                        <!-- Objects Section -->
                        <div v-if="currentSessionDetails.objects_detail && currentSessionDetails.objects_detail.length > 0">
                            <div v-for="obj in currentSessionDetails.objects_detail" :key="obj.name" 
                                 class="bg-white border border-gray-200 rounded-lg overflow-hidden shadow-sm mb-4">
                                <div class="bg-gradient-to-r from-gray-50 to-gray-100 px-6 py-4 border-b border-gray-200">
                                    <div class="flex justify-between items-center">
                                        <h4 class="text-lg font-bold text-gray-900">📷 {{ obj.name }}</h4>
                                        <button @click="removeObjectFromSession(obj.name)" 
                                                class="px-3 py-1 bg-red-500 hover:bg-red-600 text-white text-sm rounded transition">
                                            Remove Object
                                        </button>
                                    </div>
                                </div>
                                
                                <div class="p-6">
                                    <!-- Frames by filter and exposure, and how many went into the final image -->
                                    <template v-for="table in [frameTable(obj)]"><div class="frame-table-box"><table class="frame-table wide">
                                        <thead>
                                            <tr>
                                                <th scope="col" class="tick"><input type="checkbox" :aria-label="'All frames of ' + obj.name" :checked="table.ticked.length === table.rows.length" :indeterminate="table.ticked.length > 0 && table.ticked.length < table.rows.length" @change="tickAll(table, $event.target.checked)"></th>
                                                <th scope="col" class="filter">Filter</th>
                                                <th scope="col" class="exposure">Exposure</th>
                                                <th scope="col">Frames</th>
                                                <th v-if="table.measured" scope="col" title="Frames past a limit for star size, eccentricity or signal. See Quality below.">Flagged</th>
                                                <th v-if="table.image" scope="col">Used</th>
                                                <th scope="col">Total time</th>
                                                <th v-if="table.image" scope="col">Used time</th>
                                                <th scope="col" title="Estimated from the dimensions of the frames">Size (Lights)</th>
                                                <th v-for="[kind, name] in CALIBRATION" :key="kind" scope="col" class="calibration" :title="'In this set, for these light frames: ' + name">{{ { bias: 'Bias', darks: 'Dark', flats: 'Flat' }[kind] }}</th>
                                                <th scope="col" title="On the first line that uses the files, so each file counts once">Size (Calibration)</th>
                                                <th scope="col">Total size</th>
                                            </tr>
                                        </thead>
                                        <tbody v-for="filter in table.filters" :key="filter.name">
                                            <!-- On a phone the name has a line of its own -->
                                            <tr class="filter-line"><th scope="rowgroup" :colspan="10 + (table.image ? 2 : 0) + (table.measured ? 1 : 0)">{{ filter.name }}</th></tr>
                                            <tr v-for="(row, i) in filter.rows" :key="row.exposure">
                                                <td class="tick"><input v-model="ticked" type="checkbox" :value="row.key" :aria-label="filter.name + ', ' + row.exposure + 's'"></td>
                                                <th v-if="!i" scope="rowgroup" class="filter" :rowspan="filter.rows.length">{{ filter.name }}</th>
                                                <td class="exposure">{{ row.exposure }}s</td>
                                                <td>{{ row.count.toLocaleString() }}</td>
                                                <td v-if="table.measured">{{ row.flagged?.toLocaleString() ?? '–' }}</td>
                                                <td v-if="table.image">{{ row.used.toLocaleString() }}</td>
                                                <td>{{ formatExposureTime(row.count * row.exposure) }}</td>
                                                <td v-if="table.image">{{ formatExposureTime(row.used * row.exposure) }}</td>
                                                <td>{{ fileSize(row.bytes) }}</td>
                                                <td v-for="[kind, name] in CALIBRATION" :key="kind" class="calibration" :class="{ missing: row.calibration.missing[kind] }" :title="missingText(row, name, row.calibration.missing[kind])">{{ row.calibration[kind].toLocaleString() }}<span v-if="row.calibration.missing[kind]" class="sr-only"> ({{ missingText(row, name, row.calibration.missing[kind]) }})</span></td>
                                                <td>{{ row.calibration.bytes ? fileSize(row.calibration.bytes) : '–' }}</td>
                                                <td>{{ fileSize(row.bytes + row.calibration.bytes) }}</td>
                                            </tr>
                                        </tbody>
                                        <tfoot>
                                            <tr>
                                                <td class="tick"></td>
                                                <th scope="row" class="total">Total</th>
                                                <td class="filter"></td>
                                                <td>{{ obj.total_files.toLocaleString() }}</td>
                                                <td v-if="table.measured">{{ table.flagged.toLocaleString() }}</td>
                                                <td v-if="table.image">{{ table.used.toLocaleString() }}</td>
                                                <td>{{ getTotalObjectTime(obj) }}</td>
                                                <td v-if="table.image">{{ formatExposureTime(table.usedSeconds) }}</td>
                                                <td>{{ fileSize(table.bytes) }}</td>
                                                <td v-for="[kind] in CALIBRATION" :key="kind" class="calibration">{{ obj.calibration[kind].toLocaleString() }}</td>
                                                <td>{{ fileSize(obj.calibration.bytes) }}</td>
                                                <td>{{ fileSize(table.bytes + obj.calibration.bytes) }}</td>
                                            </tr>
                                        </tfoot>
                                        <caption v-if="table.image">Used in the final image {{ table.image }}</caption>
                                    </table></div>
                                    <p v-if="table.shared" class="mt-2 text-xs text-gray-600">Each line counts all the calibration frames that fit it. Their size is only on the first line that uses them.</p>
                                    <p v-if="table.missing" class="mt-2 text-sm frame-missing">Red: no matching calibration in this set for some of the light frames.{{ table.partly.length ? ' ' + table.partly.join('. ') + '.' : '' }}</p>
                                    <p v-if="currentSessionDetails.unused_calibration.count" class="mt-2 text-xs text-gray-600">{{ dashCount(currentSessionDetails.unused_calibration.count, 'calibration frame') }} in this set, {{ fileSize(currentSessionDetails.unused_calibration.bytes) }}, {{ currentSessionDetails.unused_calibration.count === 1 ? "isn't" : "aren't" }} the best match for any of the light frames, and {{ currentSessionDetails.unused_calibration.count === 1 ? "isn't" : "aren't" }} counted here.</p>
                                    <div class="flex flex-wrap gap-2 mt-3">
                                    <button type="button" class="dash-button small danger" :disabled="!table.ticked.length || removing" @click="removeRows(table)">{{ table.ticked.length ? 'Remove ' + dashCount(table.tickedFrames, 'frame') + '…' : 'Remove…' }}</button>
                                    <button v-if="quality?.targets[obj.name]?.measured" type="button" class="dash-button small" @click="$refs.qualityRemoval.open(obj, quality.limits)">Remove frames by quality…</button>
                                    </div></template>
                                    <frame-quality v-if="quality?.targets[obj.name]" class="mt-6" :quality="quality.targets[obj.name]" :limits="quality.limits"></frame-quality>
                                </div>
                            </div>
                        </div>

                        <!-- Imaging Sessions Card -->
                        <div class="bg-gradient-to-br from-purple-50 to-pink-50 p-6 rounded-lg border border-purple-200 mb-6">
                            <!-- Collapsible Header -->
                            <div @click="imagingSessionsCollapsed = !imagingSessionsCollapsed" 
                                 class="flex justify-between items-center cursor-pointer mb-4 hover:opacity-80 transition-opacity">
                                <h4 class="text-lg font-semibold text-gray-800">📸 Source Imaging Sessions</h4>
                                <svg :class="{'rotate-180': imagingSessionsCollapsed}" 
                                     class="w-6 h-6 text-gray-600 transition-transform duration-200" 
                                     fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
                                </svg>
                            </div>
                            
                            <!-- Collapsible Content -->
                            <div v-show="!imagingSessionsCollapsed">
                                <!-- Loading State -->
                                <div v-if="imagingSessionsLoading" class="text-center py-4">
                                    <div class="spinner inline-block"></div>
                                    <span class="ml-2 text-gray-600 text-sm">Loading imaging sessions...</span>
                                </div>
                                
                                <!-- Light Frame Sessions -->
                                <div v-else-if="imagingSessions && (imagingSessions.light.length > 0 || imagingSessions.calibration.length > 0)">
                                    <div v-if="imagingSessions.light.length > 0" class="mb-6">
                                        <h5 class="font-semibold text-purple-700 mb-2 flex items-center">
                                            <span class="mr-2">🌟</span> Light Frames
                                        </h5>
                                        <div class="bg-white p-3 rounded border border-purple-200 overflow-x-auto">
                                            <table class="w-full text-sm font-mono border-collapse">
                                                <thead>
                                                    <tr class="border-b-2 border-purple-300">
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Session ID</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Date</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Camera</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Telescope</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Objects</th>
                                                        <th class="text-right py-2 px-3 font-semibold text-purple-900">Lights</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    <tr v-for="session in imagingSessions.light" :key="session.session_id" 
                                                        class="border-b border-purple-100 hover:bg-purple-50">
                                                        <td class="py-2 px-3">
                                                            <a :href="SessionPages.address('imaging-session', session.session_id)" :target="SessionPages.tabOf('imaging-session')" 
                                                               class="text-blue-600 hover:text-blue-800 hover:underline cursor-pointer">
                                                                {{ session.session_id }}
                                                            </a>
                                                        </td>
                                                        <td class="py-2 px-3">{{ session.obs_date }}</td>
                                                        <td class="py-2 px-3">{{ session.camera }}</td>
                                                        <td class="py-2 px-3">{{ session.telescope }}</td>
                                                        <td class="py-2 px-3">{{ session.objects }}</td>
                                                        <td class="py-2 px-3 text-right">{{ session.lights }}</td>
                                                    </tr>
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>

                                    <!-- Calibration Frames Section -->
                                    <div v-if="imagingSessions.calibration.length > 0">
                                        <h5 class="font-semibold text-purple-700 mb-2 flex items-center">
                                            <span class="mr-2">⚙️</span> Calibration Frames
                                        </h5>
                                        <div class="bg-white p-3 rounded border border-purple-200 overflow-x-auto">
                                            <table class="w-full text-sm font-mono border-collapse">
                                                <thead>
                                                    <tr class="border-b-2 border-purple-300">
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Session ID</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Date</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Camera</th>
                                                        <th class="text-left py-2 px-3 font-semibold text-purple-900">Telescope</th>
                                                        <th class="text-right py-2 px-3 font-semibold text-purple-900">Darks</th>
                                                        <th class="text-right py-2 px-3 font-semibold text-purple-900">Flats</th>
                                                        <th class="text-right py-2 px-3 font-semibold text-purple-900">Bias</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    <tr v-for="session in imagingSessions.calibration" :key="session.session_id" 
                                                        class="border-b border-purple-100 hover:bg-purple-50">
                                                        <td class="py-2 px-3">
                                                            <a :href="SessionPages.address('imaging-session', session.session_id)" :target="SessionPages.tabOf('imaging-session')" 
                                                               class="text-blue-600 hover:text-blue-800 hover:underline cursor-pointer">
                                                                {{ session.session_id }}
                                                            </a>
                                                        </td>
                                                        <td class="py-2 px-3">{{ session.obs_date }}</td>
                                                        <td class="py-2 px-3">{{ session.camera }}</td>
                                                        <td class="py-2 px-3">{{ session.telescope }}</td>
                                                        <td class="py-2 px-3 text-right">{{ session.darks }}</td>
                                                        <td class="py-2 px-3 text-right">{{ session.flats }}</td>
                                                        <td class="py-2 px-3 text-right">{{ session.bias }}</td>
                                                    </tr>
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </div>
                                
                                <!-- No Sessions State -->
                                <div v-else class="text-gray-500 text-sm italic">
                                    No imaging sessions found for this processing set.
                                </div>
                            </div>
                        </div>

                        <!-- Processed Files Card - UPDATED SECTION -->
                        <div v-if="processedFilesStats && processedFilesStats.has_files" class="bg-gradient-to-br from-blue-50 to-indigo-50 p-6 rounded-lg border border-blue-200 mb-6">
                            <!-- Collapsible Header -->
                            <div @click="processedFilesCollapsed = !processedFilesCollapsed" 
                                 class="flex justify-between items-center cursor-pointer mb-4 hover:opacity-80 transition-opacity">
                                <h3 class="text-xl font-semibold text-gray-800">
                                    📄 Processed Files
                                </h3>
                                <svg :class="{'rotate-180': processedFilesCollapsed}" 
                                     class="w-6 h-6 text-gray-600 transition-transform duration-200" 
                                     fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
                                </svg>
                            </div>
                            
                            <!-- Collapsible Content -->
                            <div v-show="!processedFilesCollapsed">
                                <!-- Final Files -->
                                <div v-if="processedFilesStats.final.total_count > 0" class="mb-6">
                                    <h4 class="text-lg font-medium mb-3 text-gray-700">
                                        Final Files ({{ processedFilesStats.final.total_count }})
                                        <span class="text-sm text-gray-500 font-normal">
                                            - {{ formatBytes(processedFilesStats.final.total_size) }}
                                        </span>
                                    </h4>
                                    <div class="overflow-x-auto bg-white p-3 rounded border border-gray-200">
                                        <table class="w-full text-sm font-mono border-collapse">
                                            <thead>
                                                <tr class="border-b-2 border-gray-300">
                                                    <th class="text-left py-2 px-3 font-semibold text-gray-700">File Type</th>
                                                    <th class="text-right py-2 px-3 font-semibold text-gray-700">Count</th>
                                                    <th class="text-right py-2 px-3 font-semibold text-gray-700">Total Size</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                <tr v-for="file in processedFilesStats.final.files" 
                                                    :key="file.file_type"
                                                    class="border-b border-gray-100 hover:bg-gray-50">
                                                    <td class="py-2 px-3 font-medium text-gray-900">
                                                        {{ file.file_type }}
                                                    </td>
                                                    <td class="py-2 px-3 text-gray-700 text-right">
                                                        {{ file.count }}
                                                    </td>
                                                    <td class="py-2 px-3 text-gray-700 text-right">
                                                        {{ formatBytes(file.total_size) }}
                                                    </td>
                                                </tr>
                                            </tbody>
                                            <tfoot class="bg-gray-50 border-t-2 border-gray-300">
                                                <tr>
                                                    <td class="py-2 px-3 font-semibold text-gray-900">
                                                        Total
                                                    </td>
                                                    <td class="py-2 px-3 font-semibold text-gray-900 text-right">
                                                        {{ processedFilesStats.final.total_count }}
                                                    </td>
                                                    <td class="py-2 px-3 font-semibold text-gray-900 text-right">
                                                        {{ formatBytes(processedFilesStats.final.total_size) }}
                                                    </td>
                                                </tr>
                                            </tfoot>
                                        </table>
                                    </div>
                                </div>
                                
                                <!-- Intermediate Files -->
                                <div v-if="processedFilesStats.intermediate.total_count > 0">
                                    <h4 class="text-lg font-medium mb-3 text-gray-700">
                                        Intermediate Files ({{ processedFilesStats.intermediate.total_count }})
                                        <span class="text-sm text-gray-500 font-normal">
                                            - {{ formatBytes(processedFilesStats.intermediate.total_size) }}
                                        </span>
                                    </h4>
                                    <div class="overflow-x-auto bg-white p-3 rounded border border-gray-200">
                                        <table class="w-full text-sm font-mono border-collapse">
                                            <thead>
                                                <tr class="border-b-2 border-gray-300">
                                                    <th class="text-left py-2 px-3 font-semibold text-gray-700">File Type</th>
                                                    <th class="text-right py-2 px-3 font-semibold text-gray-700">Count</th>
                                                    <th class="text-right py-2 px-3 font-semibold text-gray-700">Total Size</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                <tr v-for="file in processedFilesStats.intermediate.files" 
                                                    :key="file.file_type"
                                                    class="border-b border-gray-100 hover:bg-gray-50">
                                                    <td class="py-2 px-3 font-medium text-gray-900">
                                                        {{ file.file_type }}
                                                    </td>
                                                    <td class="py-2 px-3 text-gray-700 text-right">
                                                        {{ file.count }}
                                                    </td>
                                                    <td class="py-2 px-3 text-gray-700 text-right">
                                                        {{ formatBytes(file.total_size) }}
                                                    </td>
                                                </tr>
                                            </tbody>
                                            <tfoot class="bg-gray-50 border-t-2 border-gray-300">
                                                <tr>
                                                    <td class="py-2 px-3 font-semibold text-gray-900">
                                                        Total
                                                    </td>
                                                    <td class="py-2 px-3 font-semibold text-gray-900 text-right">
                                                        {{ processedFilesStats.intermediate.total_count }}
                                                    </td>
                                                    <td class="py-2 px-3 font-semibold text-gray-900 text-right">
                                                        {{ formatBytes(processedFilesStats.intermediate.total_size) }}
                                                    </td>
                                                </tr>
                                            </tfoot>
                                        </table>
                                    </div>
                                </div>
                                
                                <!-- No Files Message -->
                                <div v-if="!loadingProcessedStats && processedFilesStats.final.total_count === 0 && processedFilesStats.intermediate.total_count === 0" 
                                     class="text-center py-4 text-gray-500">
                                    No processed files cataloged for this set yet
                                </div>
                            </div>
                        </div>

                        <!-- At the very bottom, away from the everyday buttons -->
                        <div class="mt-10 pt-4 border-t border-gray-200 flex flex-wrap items-center justify-between gap-3">
                            <p class="text-sm text-gray-600">Delete this processing set. You choose whether its files and notes are kept.</p>
                            <button type="button" class="dash-button small danger" @click="deleteSession">Delete Set…</button>
                        </div>
                    </div>
            </div>
        </div>
    `,
    
    data() {
        return {
            SessionPages, AstroBin, CALIBRATION, dashCount,
            shownId: null,
            deleted: false,
            loadError: null,
            currentSessionDetails: null,
            sessionDetailsLoading: false,
            webdavStatus: null,
            webdavInfo: null,
            nativeFilePath: null,
            imagingSessions: null,
            imagingSessionsLoading: false,
            statusEditing: false,
            processedFilesStats: null,
            loadingProcessedStats: false,
            finalImages: null,
            historyImages: null,  // the same images, with the frames that went into them
            choosingImage: false,
            picture: null,  // where the session's picture points
            framing: null,  // how the light frames are framed
            removing: false,
            planner: '',  // address with the target of this set
            ticked: [],  // lines of the frames tables
            quality: null,  // of the light frames, by target
            pictureFailed: false,
            saving: null,  // writing the picture's position into its XISF file
            astrobinInput: null,  // null when showing a saved link

            // Collapsible card states
            processedFilesCollapsed: false,
            imagingSessionsCollapsed: false,

            // S3 Backup status
            backupStatus: null,
            loadingBackupStatus: false,
            backingUp: null,  // 'intermediate' or 'final' while uploading
            s3BackupEnabled: null,
            s3BackupError: false,
        };
    },

    components: {
        'dash-picture': DashPicture,
        'sky-picture': SkyPicture,
        'sky-framings': SkyFramings,
        'frame-quality': FrameQuality,
        'session-sky': SessionSky,
        'final-images': FinalImages,
        'matching-frames': MatchingFrames,
        'quality-removal': QualityRemoval
    },

    computed: {
        // As much sky as the picture has, with a little around it
        aladin() { const { ra, dec, field } = this.picture.sky; return aladinAddress(ra, dec, Math.max(...field) / 60 * 1.3); },
        largePicture() { return this.$root.thumbnail.processingSession(this.currentSessionDetails.id) + '&large=true'; },
        pictureName() {
            if (this.picture.picture === 'light') return 'A light frame. There is no final image yet.';
            return this.finalImages?.shown ? `Final image: ${this.finalImages.shown}` : 'Final image';
        },
        canChange() { return this.finalImages && (this.finalImages.images.length > 1 || this.finalImages.chosen); },
        savingNow() { return ['solving', 'writing'].includes(this.saving?.state); },
        savingText() {
            return {
                solving: 'Finding the position of the XISF file…',
                writing: 'Writing the file. Large files take a minute or more…',
                done: `Saved in ${this.saving?.message}.`,
                failed: `Not saved, and the file is unchanged: ${this.saving?.message}`,
            }[this.saving?.state] || '';
        },
        title() { return this.currentSessionDetails?.name || (this.deleted ? 'Deleted' : this.loadError ? 'Not found' : '…'); },
        index() { return this.$root.ids.indexOf(this.shownId); },
    },

    watch: {
        title(title) { document.title = `${title} - AstroCat`; },
    },

    methods: {
        async setAdopted(adopted) {
            const sessionId = this.currentSessionDetails.id;
            if (!adopted && !confirm('Un-adopt this set? If it has no files it will count as an orphan again and could be removed by Clean Up Orphans.')) {
                return;
            }
            try {
                await axios.post(`/api/processing-sessions/${encodeURIComponent(sessionId)}/adopt`, { adopted });
                this.currentSessionDetails.adopted = adopted;
                await window.refreshStats();
            } catch (error) {
                console.error('Error updating adopted flag:', error);
                this.$toast?.error?.('Failed to update the set.');
            }
        },

        async updateStatusDropdown() {
            try {
                const sessionId = this.currentSessionDetails.id;
                const newStatus = this.currentSessionDetails.status;
                const payload = { status: newStatus };
                await ApiService.processingSessions.updateStatus(sessionId, payload);
                await window.refreshStats();
                this.$toast?.success?.(`Status updated to ${this.formatProcessingStatus(newStatus)}.`);
            } catch (error) {
                console.error('Error updating session status:', error);
                this.$toast?.error?.('Failed to update the status.');
            }
            this.$parent.loadProcessingSessions();
        },

        async show(sessionId) {
            this.shownId = sessionId;
            this.sessionDetailsLoading = true;
            this.deleted = false;
            this.loadError = null;
            try {
                const { data } = await ApiService.processingSessions.getById(sessionId);
                // The next set may have been opened meanwhile
                if (this.shownId !== sessionId) return;
                this.currentSessionDetails = data;
                this.ticked = [];
                this.astrobinInput = data.astrobin_url ? null : '';
                this.webdavInfo = this.nativeFilePath = this.imagingSessions = this.processedFilesStats = this.historyImages = null;
                this.loadFinalImages(sessionId);
                this.quality = null;
                this.loadQuality(sessionId);

                await this.loadWebDAVInfo(sessionId);
                await this.checkBackupStatus();
                await this.loadImagingSessions(sessionId);
                await this.loadProcessedFileStats(sessionId);
            } catch (error) {
                if (this.shownId !== sessionId) return;
                console.error('Error loading set details:', error);
                this.currentSessionDetails = null;
                this.loadError = error.response?.status === 404 ? 'There is no processing set with this ID.'
                    : `Failed to load the set: ${error.response?.data?.detail || error.message}`;
            } finally {
                if (this.shownId === sessionId) this.sessionDetailsLoading = false;
            }
        },

        loadQuality(sessionId) {
            ApiService.quality.ofProcessingSet(sessionId)
                .then(({ data }) => { if (this.currentSessionDetails?.id === sessionId) this.quality = data; })
                .catch(error => console.error('Error loading the quality of the frames:', error));
        },

        // The same set again, without hiding what is shown or typed
        async refresh() {
            const id = this.shownId;
            if (!this.currentSessionDetails || this.sessionDetailsLoading) return;
            try {
                const { data } = await ApiService.processingSessions.getById(id);
                if (this.shownId !== id || this.sessionDetailsLoading) return;
                this.currentSessionDetails = data;
                this.loadQuality(id);
                await Promise.all([this.refreshPicture(id), this.loadImagingSessions(id, true), this.loadProcessedFileStats(id)]);
            } catch (error) {
                console.error('Error refreshing the set:', error);
                if (error.response?.status === 404 && this.shownId === id) this.showDeleted();
            }
        },

        showDeleted() {
            this.currentSessionDetails = null;
            this.deleted = true;
        },

        async editAstrobinUrl() {
            this.astrobinInput = this.currentSessionDetails.astrobin_url;
            await this.$nextTick();
            this.$refs.astrobin.focus();
        },

        async saveAstrobinUrl() {
            try {
                const { data } = await ApiService.processingSessions.setAstrobinUrl(this.currentSessionDetails.id, this.astrobinInput);
                this.currentSessionDetails.astrobin_url = data.astrobin_url;
                this.astrobinInput = data.astrobin_url ? null : '';
                this.$root.loadProcessingSessions();
            } catch (error) {
                alert(`Failed to save the AstroBin link: ${error.response?.data?.detail || error.message}`);
            }
        },

        async loadFinalImages(sessionId) {
            this.finalImages = null;
            this.picture = null;
            this.framing = null;
            this.planner = '';
            this.choosingImage = false;
            this.saving = null;
            await this.refreshPicture(sessionId);
            if (this.picture?.can_save) this.followSaving(sessionId);
        },

        async refreshPicture(sessionId) {
            try {
                const [images, picture] = await Promise.all([
                    ApiService.processingSessions.getFinalImages(sessionId), ApiService.processingSessions.getSky(sessionId)]);
                if (this.currentSessionDetails?.id !== sessionId) return;
                this.finalImages = images.data;
                this.picture = picture.data.picture ? picture.data : null;
                this.framing = picture.data;
                this.pictureFailed = false;
            } catch (error) {
                console.error('Error loading the picture:', error);
            }
        },

        async saveSolution() {
            const sessionId = this.currentSessionDetails.id, file = this.finalImages.shown;
            if (!confirm(`Write the position into the XISF file of ${file}?\n\nOnly the header changes, and the image data stays the same. The file will be uploaded again the next time you back up this set.`)) return;
            try {
                this.saving = (await ApiService.processingSessions.saveSolution(sessionId, file)).data;
                this.followSaving(sessionId);
            } catch (error) {
                this.saving = { state: 'failed', message: error.response?.data?.detail || error.message };
            }
        },

        // Until it's done, or another session is open
        async followSaving(sessionId) {
            clearTimeout(this.savingTimer);
            try {
                const { data } = await ApiService.processingSessions.getSaveSolution(sessionId);
                if (this.currentSessionDetails?.id !== sessionId) return;
                const wasRunning = this.savingNow;
                if (['solving', 'writing'].includes(data.state) || wasRunning) this.saving = data;
                if (this.savingNow) this.savingTimer = setTimeout(() => this.followSaving(sessionId), 2000);
                else if (wasRunning) await this.refreshPicture(sessionId);
            } catch (error) {
                if (this.savingNow) this.savingTimer = setTimeout(() => this.followSaving(sessionId), 5000);
            }
        },

        async chooseImage(file) {
            const sessionId = this.currentSessionDetails.id;
            try {
                await ApiService.processingSessions.setThumbnail(sessionId, file);
                if (!this.savingNow) this.saving = null;
                this.$root.pictureVersion++;
                SessionPages.changed({ picture: true });
                await this.refreshPicture(sessionId);
            } catch (error) {
                alert(`Failed to change the image: ${error.response?.data?.detail || error.message}`);
            }
        },

        async loadImagingSessions(sessionId, quiet = false) {
            this.imagingSessionsLoading = !quiet;
            try {
                const response = await ApiService.processingSessions.getFiles(sessionId);
                if (this.shownId !== sessionId) return;
                const files = response.data;
                
                const sessionMap = new Map();

                files.forEach(file => {
                    if (!file.imaging_session_id) return;

                    const key = file.imaging_session_id;
                    if (!sessionMap.has(key)) {
                        sessionMap.set(key, {
                            session_id: file.imaging_session_id,
                            obs_date: file.obs_date || 'Unknown',
                            camera: file.camera || 'Unknown',
                            telescope: file.telescope || 'Unknown',
                            objects: new Set(),
                            lights: 0,
                            darks: 0,
                            flats: 0,
                            bias: 0
                        });
                    }
                    
                    const session = sessionMap.get(key);
                    if (file.object && file.object !== 'CALIBRATION') {
                        session.objects.add(file.object);
                    }
                    
                    const frameType = file.frame_type;
                    if (frameType === 'LIGHT') session.lights++;
                    else if (frameType === 'DARK') session.darks++;
                    else if (frameType === 'FLAT') session.flats++;
                    else if (frameType === 'BIAS') session.bias++;
                });
                
                const allSessions = Array.from(sessionMap.values()).map(s => ({
                    ...s,
                    objects: Array.from(s.objects).join(', ') || 'Calibration'
                }));
                
                this.imagingSessions = {
                    light: allSessions.filter(s => s.lights > 0),
                    calibration: allSessions.filter(s => s.darks > 0 || s.flats > 0 || s.bias > 0)
                };
                
            } catch (error) {
                console.error('Error loading imaging sessions:', error);
                this.imagingSessions = { light: [], calibration: [] };
            } finally {
                this.imagingSessionsLoading = false;
            }
        },

        async loadWebDAVInfo(sessionId) {
            try {
                const response = await fetch(`/api/webdav/session/${sessionId}`);
                if (response.ok) {
                    this.webdavInfo = await response.json();
                    const platform = this.detectPlatform();
                    if (platform === 'windows') {
                        this.nativeFilePath = this.webdavInfo.instructions.windows_explorer;
                    } else if (platform === 'mac') {
                        this.nativeFilePath = this.webdavInfo.webdav_root;
                    } else {
                        this.nativeFilePath = this.webdavInfo.webdav_root;
                    }
                }
            } catch (error) {
                console.error('Error loading WebDAV info:', error);
            }
        },

        detectPlatform() {
            const userAgent = window.navigator.userAgent.toLowerCase();
            if (userAgent.indexOf('win') !== -1) return 'windows';
            if (userAgent.indexOf('mac') !== -1) return 'mac';
            return 'linux';
        },

        copySessionIdToClipboard() {
            if (!this.currentSessionDetails) return;
            const sessionId = this.currentSessionDetails.id;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(sessionId).then(() => {
                    this.showCopyFeedback(sessionId);
                }).catch(err => {
                    console.error('Clipboard API failed:', err);
                    this.fallbackCopy(sessionId);
                });
            } else {
                this.fallbackCopy(sessionId);
            }
        },

        copyPathToClipboard() {
            if (!this.nativeFilePath) return;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(this.nativeFilePath).then(() => {
                    this.showCopyFeedback(this.nativeFilePath);
                }).catch(err => {
                    console.error('Clipboard API failed:', err);
                    this.fallbackCopy(this.nativeFilePath);
                });
            } else {
                this.fallbackCopy(this.nativeFilePath);
            }
        },

        fallbackCopy(text) {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            try {
                document.execCommand('copy');
                this.showCopyFeedback(text);
            } catch (err) {
                console.error('Fallback copy failed:', err);
                alert('Failed to copy to clipboard. Please copy manually: ' + text);
            } finally {
                document.body.removeChild(textarea);
            }
        },

        showCopyFeedback(originalText) {
            if (event && event.target) {
                const element = event.target;
                const originalBg = element.style.background;
                const originalColor = element.style.color;
                element.style.background = '#10b981';
                element.style.color = 'white';
                element.textContent = '✓ Copied!';
                setTimeout(() => {
                    element.style.background = originalBg;
                    element.style.color = originalColor;
                    element.textContent = originalText;
                }, 1500);
            }
        },

        deleteSession() {
            this.$root.$refs.deleteSessionDialog.ask(this.currentSessionDetails.id);
        },

        findMatching() {
            this.$refs.matching.search();
            this.$refs.matching.$el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },

        lightsAdded() {
            this.refresh();
            SessionPages.changed();
        },

        findCalibrationFromDetails() {
            const app = this.$root;
            app.findCalibrationFiles(this.currentSessionDetails.id, this.currentSessionDetails.name);
        },

        async groupFlats() {
            const id = this.currentSessionDetails.id;
            try {
                const { groups, untracked } = (await ApiService.processingSessions.groupFlats(id, true)).data;
                const lines = groups.map(g => {
                    const nights = g.nights.map(n => n.date + (n.days_from_flats ? ` (${n.days_from_flats}d)` : '')).join(', ');
                    return `${g.folder}: ${g.lights} lights, ${g.flats} flats${nights ? '\n    nights: ' + nights : ''}`;
                });
                let message = `Move this set's lights and flats into these folders?\n\n${lines.join('\n')}\n\n`;
                if (untracked) {
                    message += `${untracked} files in the set's folders aren't part of this set and will stay where they are.\n\n`;
                }
                message += 'Original FITS files are not changed. PixInsight projects that point to the current folders will need their paths updated.';
                if (!confirm(message)) return;

                const result = (await ApiService.processingSessions.groupFlats(id)).data;
                alert(`Moved ${result.moved} files into ${result.groups.length} folders.\n\nIn WBPP, add the raw folder and use FLATSET as a grouping keyword (Pre only).`);
                await this.show(id);
            } catch (error) {
                console.error('Error grouping flats:', error);
                alert(`Failed to group flats: ${error.response?.data?.detail || error.message}`);
            }
        },

        openCalibrationScoring() {
            const id   = this.currentSessionDetails.id;
            const name = this.currentSessionDetails.name;
            this.$root.$refs.calibrationScoringModal.runScoring(id, name);
        },

        openMarkdownEditor() {
            const sessionId = this.currentSessionDetails.id.trim();
            const sessionName = this.currentSessionDetails.name.trim();
            const url = `/editor?session_id=${sessionId}&session_name=${encodeURIComponent(sessionName)}`;
            window.open(url, '_blank');
        },

        // The target's frames by filter and exposure. The used ones are those in the set's picture if it was
        // made from this target, and otherwise in the newest image that was. Without such an image, image is empty.
        frameTable(obj) {
            const picture = this.finalImages?.shown?.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
            const made = (this.historyImages || []).filter(image => image.exposures.some(g => g.used))
                .map(image => ({ name: image.name, groups: image.exposures.filter(g => g.chosen && g.object === obj.name) }))
                .filter(image => image.groups.length);
            const image = made.find(i => i.name === picture) || made[0];
            // Exposures that the user added by hand have no list of frames, and count in full as in the CSV
            const used = (filter, exposure) => (image?.groups || [])
                .filter(g => g.filter.toLowerCase() === filter.toLowerCase() && g.exposure === exposure)
                .reduce((sum, g) => sum + (g.used || g.frames), 0);
            const quality = this.quality?.targets[obj.name];
            const measured = new Map((quality?.frames_list || []).filter(f => f.state !== 'waiting').map(f => [f.id, f.flags.length > 0]));
            // Nothing, rather than 0, if none of the frames are measured yet
            const flagged = (ids) => ids.some(id => measured.has(id)) ? ids.filter(id => measured.get(id)).length : null;
            const filters = obj.filters.map(f => ({
                name: f.filter,
                rows: f.exposure_breakdown.map(e => ({
                    key: JSON.stringify([obj.name, f.filter, e.exposure]), name: `${f.filter}, ${e.exposure}s`, calibration: e.calibration,
                    exposure: e.exposure, count: e.count, ids: e.file_ids, bytes: e.bytes, used: used(f.filter, e.exposure), flagged: flagged(e.file_ids),
                })),
            }));
            const rows = filters.flatMap(f => f.rows), ticked = rows.filter(r => this.ticked.includes(r.key));
            return {
                rows, ticked, tickedFrames: ticked.reduce((sum, r) => sum + r.count, 0),
                shared: CALIBRATION.some(([kind]) => rows.reduce((sum, r) => sum + r.calibration[kind], 0) > obj.calibration[kind]),
                missing: rows.some(r => CALIBRATION.some(([kind]) => r.calibration.missing[kind])),
                // A 0 speaks for itself, but not a number that is only for some of the lights
                partly: rows.flatMap(r => CALIBRATION.filter(([kind]) => r.calibration[kind] && r.calibration.missing[kind])
                    .map(([kind, name]) => `${r.name}: ${this.missingText(r, name, r.calibration.missing[kind])}`)),
                filters, image: image?.name, measured: measured.size > 0,
                flagged: rows.reduce((sum, r) => sum + (r.flagged || 0), 0),
                used: rows.reduce((sum, r) => sum + r.used, 0),
                bytes: rows.reduce((sum, r) => sum + r.bytes, 0),
                usedSeconds: rows.reduce((sum, r) => sum + r.used * r.exposure, 0),
            };
        },

        missingText({ count }, name, missing) {
            return !missing ? null : missing < count ? `${missing} of ${count} lights have no ${name}` : `no ${name}`;
        },

        tickAll({ rows }, on) {
            const keys = rows.map(r => r.key);
            this.ticked = this.ticked.filter(key => !keys.includes(key)).concat(on ? keys : []);
        },

        fileSize(bytes) {
            return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
        },

        getTotalObjectTime(obj) {
            let totalSeconds = 0;
            if (obj.filters) {
                obj.filters.forEach(filter => {
                    totalSeconds += filter.total_exposure || 0;
                });
            }
            return this.formatExposureTime(totalSeconds);
        },

        async removeLights(sessions) {
            const id = this.currentSessionDetails.id;
            const groups = sessions.map(s => ({ session_id: s.session_id, object: s.object }));
            await this.takeOut(id, (dryRun) => ApiService.processingSessions.removeLights(id, groups, dryRun));
        },

        // The ticked lines of a table of frames
        async removeRows({ ticked }) {
            const id = this.currentSessionDetails.id, ids = ticked.flatMap(r => r.ids), keys = ticked.map(r => r.key);
            const removed = await this.takeOut(id, (dryRun) => ApiService.processingSessions.removeLightFiles(id, ids, dryRun), `all ${ticked.map(r => r.name).join('; ')}: `);
            if (removed) this.ticked = this.ticked.filter(key => !keys.includes(key));
        },

        async removeByQuality(fileIds) {
            const id = this.currentSessionDetails.id;
            await this.takeOut(id, (dryRun) => ApiService.processingSessions.removeLightFiles(id, fileIds, dryRun));
        },

        // Asks first, with what a dry run says would go
        async takeOut(id, remove, what = '') {
            this.removing = true;
            try {
                const { data } = await remove(true);
                const notes = [];
                if (!data.lights_left) notes.push('No light frames will be left in this set.');
                else if (data.filters_lost.length) notes.push(`No light frames will be left in this set for: ${data.filters_lost.join(', ')}.`);
                const calibration = [['DARK', 'dark'], ['FLAT', 'flat'], ['BIAS', 'bias frame']].filter(([type]) => data.calibration[type])
                    .map(([type, name]) => dashCount(data.calibration[type], name)).join(', ');
                if (calibration) notes.push(`Calibration that nothing else in the set needs will go too: ${calibration}.`);
                notes.push('Only the links in the set\'s folder are removed. Your original FITS files stay, and you can add them again.');
                if (!confirm(`Remove ${what}${dashLights(data.lights, data.hours * 3600)} from this set?\n\n${notes.join('\n\n')}`)) return;
                await remove(false);
                this.$refs.qualityRemoval?.close();
            } catch (error) {
                alert(`Failed to remove the light frames: ${error.response?.data?.detail || error.message}`);
                return;
            } finally {
                this.removing = false;
            }
            this.$root.loadProcessingSessions();
            this.$root.loadImagingSessions();
            if (this.currentSessionDetails?.id === id) await this.refresh();
            await window.refreshStats();
            return true;
        },

        async removeObjectFromSession(objectName) {
            try {
                if (!confirm(`Remove all "${objectName}" light frames and associated calibration files from this set?`)) {
                    return;
                }
                
                const response = await ApiService.processingSessions.removeObject(
                    this.currentSessionDetails.id,
                    objectName
                );
                
                const result = response.data;
                let message = `Removed ${result.removed_light_frames} light frames`;
                if (result.removed_calibration_frames > 0) {
                    message += ` and ${result.removed_calibration_frames} orphaned calibration frames`;
                }
                
                if (result.session_empty) {
                    const deleteSession = confirm(
                        `${message}.\n\nNo objects remain in this set. Delete the entire processing set?`
                    );
                    
                    if (deleteSession) {
                        this.deleteSession();
                    }
                } else {
                    alert(message);
                }
                
                await this.show(this.currentSessionDetails.id);
                await window.refreshStats();
                
            } catch (error) {
                console.error('Error removing object from session:', error);
                alert(`Failed to remove object: ${error.response?.data?.detail || error.message}`);
            }
        },

        formatExposureTime(seconds) {
            if (!seconds) return '0m';
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            if (hours > 0) {
                return `${hours}h ${minutes}m`;
            }
            return `${minutes}m`;
        },

        async checkWebdavStatus() {
            try {
                const response = await fetch('/api/webdav/status');
                this.webdavStatus = await response.json();
            } catch (error) {
                console.error('Error checking WebDAV status:', error);
                this.webdavStatus = { running: false };
            }
        },

        openFileBrowser() {
            if (this.currentSessionDetails && this.currentSessionDetails.id) {
                const url = `/file-browser?session_id=${encodeURIComponent(this.currentSessionDetails.id)}`;
                window.open(url, '_blank');
            }
        },

        async loadProcessedFileStats(sessionId) {
            this.loadingProcessedStats = true;
            try {
                const response = await fetch(`/api/processed-files/session/${sessionId}/stats`);
                if (response.ok && this.shownId === sessionId) {
                    this.processedFilesStats = await response.json();
                }
            } catch (error) {
                console.error('Error loading processed file stats:', error);
            } finally {
                this.loadingProcessedStats = false;
            }
        },

        getProcessingStatusClass(status) {
            const classes = {
                'not_started': 'bg-gray-100 text-gray-800',
                'in_progress': 'bg-blue-100 text-blue-800',
                'complete': 'bg-green-100 text-green-800'
            };
            return classes[status] || 'bg-gray-100 text-gray-800';
        },
        
        formatProcessingStatus(status) {
            const labels = {
                'not_started': 'Not Started',
                'in_progress': 'In Progress',
                'complete': 'Complete'
            };
            return labels[status] || status;
        },
        
        formatDate(dateString) {
            if (!dateString) return 'N/A';
            return new Date(dateString).toLocaleDateString();
        },

        /**
         * Format bytes to human-readable size
         * NEW: Matches the formatBytes function from S3 backup code
         */
        formatBytes(bytes) {
            if (!bytes || bytes === 0) return '0 B';
            const units = ['B', 'KB', 'MB', 'GB', 'TB'];
            let size = bytes;
            let i = 0;
            while (size >= 1024 && i < units.length - 1) {
                size /= 1024;
                i++;
            }
            return `${size.toFixed(2)} ${units[i]}`;
        },

        async checkBackupStatus() {
            if (!this.currentSessionDetails) return;
            
            this.loadingBackupStatus = true;
            this.s3BackupError = false;
            
            try {
                const response = await fetch(
                    `/s3-backup/api/processing-session/${this.currentSessionDetails.id}/backup-status`
                );
                
                if (!response.ok) {
                    throw new Error('Failed to check backup status');
                }
                
                const data = await response.json();
                this.backupStatus = data;
                this.s3BackupEnabled = data.s3_enabled;
                
            } catch (error) {
                console.error('Error checking backup status:', error);
                this.s3BackupError = true;
            } finally {
                this.loadingBackupStatus = false;
            }
        },

        kindLabel(kind) {
            return kind === 'final' ? 'Final' : 'Intermediate';
        },

        backedUp(kind) {
            const { backed_up_files: done, total_files: total } = this.backupStatus[kind];
            return `${this.kindLabel(kind)}: ${done} of ${total} files backed up`;
        },

        // Files already in S3 and unchanged are skipped, so this also finishes a partial backup
        async backupFiles(kind) {
            if (!this.currentSessionDetails || this.backingUp) return;

            const id = this.currentSessionDetails.id;
            const { backed_up_files: done, total_files: total } = this.backupStatus[kind];
            const question = done
                ? `Finish backing up the ${kind} files for this set?\n\n${done} of ${total} files are already in S3. The other ${total - done} will be uploaded, and any that changed since.`
                : `Back up the ${kind} files for this set?\n\nThis will upload ${total} files to S3.`;
            if (!confirm(question)) return;

            this.backingUp = kind;
            try {
                const response = await fetch(`/s3-backup/api/processing-session/${id}/backup-${kind}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' }
                });
                if (!response.ok) {
                    const error = await response.json();
                    throw new Error(error.detail || 'Backup failed');
                }
                const { stats } = await response.json();
                alert(`${stats.failed ? 'Some files failed to back up' : 'Backup complete'}.\n\nUploaded: ${stats.uploaded}\nSkipped: ${stats.skipped}\nFailed: ${stats.failed}`);
            } catch (error) {
                console.error(`Error backing up ${kind} files:`, error);
                alert(`Backup error: ${error.message}`);
            } finally {
                this.backingUp = null;
            }
            await this.checkBackupStatus();
        },

    },

    async mounted() {
        await this.checkWebdavStatus();
    },
};

window.ProcessingSetPage = ProcessingSetPage;
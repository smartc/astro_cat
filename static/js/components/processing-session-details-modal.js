/**
 * Processing Set Details Modal Component
 * ONLY CHANGED: Updated processed files stats tables to match imaging sessions table style
 * and added formatBytes() function for smart file size formatting
 */

const ProcessingSessionDetailsModal = {
    template: `
        <div v-if="showSessionDetailsModal" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 250;">
            <div class="bg-white rounded-lg w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col">
                <!-- Modal Header with Starfield -->
                <div class="relative text-white p-4" style="min-height: 80px;">
                    <starfield-background :num-stars="30" :min-size="0.3" :max-size="0.7"></starfield-background>
                    <div class="relative z-10">
                        <div class="flex justify-between items-center">
                            <h2 class="text-xl font-bold">Processing Set Details</h2>
                            <button data-dialog-close aria-label="Close" @click="closeSessionDetailsModal" class="text-white hover:text-gray-200">
                                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                        <!-- Session ID (clickable to copy) -->
                        <div v-if="currentSessionDetails" class="mt-2 text-sm">
                            <span class="text-gray-200 mr-2">🆔 Set ID:</span>
                            <code @click="copySessionIdToClipboard" 
                                  class="bg-white bg-opacity-20 px-2 py-1 rounded cursor-pointer hover:bg-opacity-30 transition-colors"
                                  title="Click to copy the set ID">
                                {{ currentSessionDetails.id }}
                            </code>
                        </div>
                        <!-- WebDAV Path (clickable to copy) -->
                        <div v-if="webdavStatus && webdavStatus.running && nativeFilePath" class="mt-2 text-sm">
                            <span class="text-gray-200 mr-2">📂 Quick Access:</span>
                            <code @click="copyPathToClipboard" 
                                  class="break-all bg-white bg-opacity-20 px-2 py-1 rounded cursor-pointer hover:bg-opacity-30 transition-colors"
                                  title="Click to copy path">
                                {{ nativeFilePath }}
                            </code>
                        </div>
                    </div>
                </div>
                
                <!-- Modal Body -->
                <div class="flex-1 overflow-y-auto p-6" style="max-height: calc(90vh - 200px);">
                    <!-- Loading State -->
                    <div v-if="sessionDetailsLoading" class="flex justify-center items-center py-12">
                        <div class="spinner"></div>
                        <span class="ml-3 text-gray-600">Loading set details...</span>
                    </div>
                    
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
                            <sky-picture v-if="picture.sky" :sky="picture.sky" :src="largePicture" :alt="pictureName"></sky-picture>
                            <template v-else>
                                <img v-if="!pictureFailed" class="block mx-auto rounded-lg" style="max-width: 100%; max-height: 70vh; min-height: 120px; background: #0b1020" :src="largePicture" :alt="pictureName" @error="pictureFailed = true">
                                <p v-else class="text-sm text-gray-600">This picture can't be shown.</p>
                            </template>
                            <p class="text-sm text-gray-600 mt-2 break-words">{{ pictureName }}</p>
                            <div v-if="picture.can_save || saving" class="flex flex-wrap items-center gap-3 mt-2 text-sm text-gray-600">
                                <button v-if="picture.can_save" type="button" class="dash-button small" :disabled="savingNow" @click="saveSolution">Save position in the XISF file</button>
                                <span role="status">{{ savingText }}</span>
                            </div>
                        </div>

                        <!-- How the lights are framed, and which imaging sessions they are from -->
                        <div v-if="framing && (framing.framings.length || framing.unplaced)" class="bg-white border border-gray-200 rounded-lg p-4 mb-6">
                            <sky-framings :key="currentSessionDetails.id" :framings="framing.framings" :map="framing.map" :unplaced="framing.unplaced" :busy="removing" @remove="removeLights"></sky-framings>
                        </div>

                        <final-images :set-id="currentSessionDetails.id" @loaded="historyImages = $event"></final-images>

                        <!-- Notes -->
                        <div v-if="currentSessionDetails.notes" class="bg-yellow-50 p-4 rounded-lg border border-yellow-200 mb-6">
                            <h4 class="font-semibold text-yellow-800 mb-2">Notes</h4>
                            <p class="text-sm text-yellow-700 whitespace-pre-wrap">{{ currentSessionDetails.notes }}</p>
                        </div>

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
                                    <!-- Filters Breakdown -->
                                    <div class="font-mono text-sm space-y-3">
                                        <div v-for="filter in obj.filters" :key="filter.filter">
                                            <!-- First exposure on same line as filter name -->
                                            <div v-if="filter.exposure_breakdown.length > 0" class="flex justify-between">
                                                <span class="font-bold text-blue-800 w-32 flex-shrink-0 text-base">{{ filter.filter }}</span>
                                                <span class="flex-1 text-gray-700">
                                                    {{ filter.exposure_breakdown[0].count }} × {{ filter.exposure_breakdown[0].exposure }}s
                                                </span>
                                                <span class="font-semibold text-gray-900 whitespace-nowrap text-right">
                                                    {{ formatExposureTime(filter.exposure_breakdown[0].total) }}
                                                </span>
                                            </div>
                                            
                                            <!-- Subsequent exposures indented -->
                                            <div v-for="(exp, index) in filter.exposure_breakdown.slice(1)" :key="exp.exposure" 
                                                 class="flex justify-between">
                                                <span class="w-32 flex-shrink-0"></span>
                                                <span class="flex-1 text-gray-700">
                                                    {{ exp.count }} × {{ exp.exposure }}s
                                                </span>
                                                <span class="font-semibold text-gray-900 whitespace-nowrap text-right">
                                                    {{ formatExposureTime(exp.total) }}
                                                </span>
                                            </div>
                                        </div>
                                    </div>

                                    <!-- Total for Object -->
                                    <div class="mt-4 pt-3 border-t-2 border-gray-400 font-mono text-sm">
                                        <div class="flex justify-between items-center">
                                            <span class="font-bold text-gray-800">TOTAL</span>
                                            <div class="text-right">
                                                <span class="text-gray-600 text-xs mr-3">{{ obj.total_files }} files</span>
                                                <span class="font-bold text-indigo-700">{{ getTotalObjectTime(obj) }}</span>
                                            </div>
                                        </div>
                                    </div>

                                    <!-- What went into the final image, where PixInsight lists its frames -->
                                    <div v-for="used in usedInFinal(obj)" :key="used.image" class="mt-6">
                                        <h5 class="font-semibold text-gray-800">Used in the final image</h5>
                                        <p class="text-sm text-gray-600 break-words">{{ used.image }}</p>
                                        <div class="font-mono text-sm mt-2">
                                            <div v-for="(group, i) in used.groups" :key="group.id" class="flex justify-between">
                                                <span class="font-bold text-blue-800 w-32 flex-shrink-0 text-base">{{ group.filter === used.groups[i - 1]?.filter ? '' : group.filter }}</span>
                                                <span class="flex-1 text-gray-700"><span class="whitespace-nowrap">{{ group.count }} of {{ group.frames }}</span> <span class="whitespace-nowrap">× {{ group.exposure }}s</span></span>
                                                <span class="font-semibold text-gray-900 whitespace-nowrap text-right">{{ formatExposureTime(group.count * group.exposure) }}</span>
                                            </div>
                                            <div class="mt-4 pt-3 border-t-2 border-gray-400 flex justify-between items-center">
                                                <span class="font-bold text-gray-800">USED</span>
                                                <div class="text-right">
                                                    <span class="text-gray-600 text-xs mr-3">{{ used.count }} of {{ obj.total_files }} files</span>
                                                    <span class="font-bold text-indigo-700">{{ formatExposureTime(used.seconds) }}</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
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
                                                            <a @click="viewImagingSession(session.session_id)" 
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
                                                            <a @click="viewImagingSession(session.session_id)" 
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

                <!-- Modal Footer with Navigation -->
                <div class="bg-gray-50 p-4 border-t border-gray-200">
                    <div class="flex flex-wrap gap-2 justify-between items-center">
                        <!-- Navigation Buttons -->
                        <div class="flex flex-wrap gap-2">
                            <button data-dialog-prev @click="navigateToPrevSession" 
                                    :disabled="!hasPreviousSession"
                                    :class="hasPreviousSession ? 'btn btn-blue' : 'btn btn-gray cursor-not-allowed'"
                                    class="text-sm">
                                ← Previous Set
                            </button>
                            <button data-dialog-next @click="navigateToNextSession" 
                                    :disabled="!hasNextSession"
                                    :class="hasNextSession ? 'btn btn-blue' : 'btn btn-gray cursor-not-allowed'"
                                    class="text-sm">
                                Next Set →
                            </button>
                        </div>

                        <!-- Action Buttons -->
                        <div class="flex flex-wrap gap-2">
                            <button v-if="webdavStatus && webdavStatus.running" 
                                    @click="openFileBrowser" 
                                    class="btn btn-green text-sm">
                                📂 Browse Files
                            </button>
                            <button @click="closeSessionDetailsModal" class="btn btn-gray text-sm">Close</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    data() {
        return {
            showSessionDetailsModal: false,
            currentSessionDetails: null,
            sessionDetailsLoading: false,
            allSessionIds: [],  
            currentSessionIndex: -1,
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
        'starfield-background': StarfieldBackground,
        'dash-picture': DashPicture,
        'sky-picture': SkyPicture,
        'sky-framings': SkyFramings,
        'frame-quality': FrameQuality,
        'final-images': FinalImages
    },

    computed: {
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
        hasPreviousSession() {
            return this.currentSessionIndex > 0;
        },
        hasNextSession() {
            return this.currentSessionIndex < this.allSessionIds.length - 1;
        }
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

        async viewProcessingSession(sessionId, allSessionIds = []) {
            try {
                this.sessionDetailsLoading = true;
                this.showSessionDetailsModal = true;
                this.allSessionIds = allSessionIds;
                this.currentSessionIndex = allSessionIds.indexOf(sessionId);
                
                const response = await ApiService.processingSessions.getById(sessionId);
                this.currentSessionDetails = response.data;
                this.astrobinInput = this.currentSessionDetails.astrobin_url ? null : '';
                this.loadFinalImages(sessionId);
                this.quality = null;
                ApiService.quality.ofProcessingSet(sessionId)
                    .then(({ data }) => { if (this.currentSessionDetails?.id === sessionId) this.quality = data; })
                    .catch(error => console.error('Error loading the quality of the frames:', error));
                
                await this.loadWebDAVInfo(sessionId);
                await this.checkBackupStatus();
                await this.loadImagingSessions(sessionId);
                await this.loadProcessedFileStats(sessionId);
                
            } catch (error) {
                console.error('Error loading session details:', error);
                this.closeSessionDetailsModal();
                alert(`Failed to load the set: ${error.response?.data?.detail || error.message}`);
            } finally {
                this.sessionDetailsLoading = false;
            }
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
                await this.refreshPicture(sessionId);
            } catch (error) {
                alert(`Failed to change the image: ${error.response?.data?.detail || error.message}`);
            }
        },

        async loadImagingSessions(sessionId) {
            this.imagingSessionsLoading = true;
            try {
                const response = await ApiService.processingSessions.getFiles(sessionId);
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

        async viewImagingSession(sessionId) {
            const app = this.$root;
            try {
                const response = await fetch('/api/imaging-sessions/ids');
                const data = await response.json();
                const allSessionIds = data.session_ids || [];
                
                this.closeSessionDetailsModal();
                
                setTimeout(() => {
                    if (app.$refs.sessionDetailModal) {
                        app.$refs.sessionDetailModal.viewSessionDetails(sessionId, allSessionIds);
                    } else {
                        console.error('Imaging session modal ref not found');
                    }
                }, 100);
                
            } catch (error) {
                console.error('Error opening imaging session modal:', error);
                alert('Failed to open imaging session details');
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

        async navigateToPrevSession() {
            if (this.hasPreviousSession) {
                this.sessionDetailsLoading = true;
                const prevSessionId = this.allSessionIds[this.currentSessionIndex - 1];
                await this.viewProcessingSession(prevSessionId, this.allSessionIds);
            }
        },
        
        async navigateToNextSession() {
            if (this.hasNextSession) {
                this.sessionDetailsLoading = true;
                const nextSessionId = this.allSessionIds[this.currentSessionIndex + 1];
                await this.viewProcessingSession(nextSessionId, this.allSessionIds);
            }
        },
        
        closeSessionDetailsModal() {
            this.showSessionDetailsModal = false;
            this.currentSessionDetails = null;
            this.sessionDetailsLoading = false;
            this.webdavInfo = null;
            this.nativeFilePath = null;
            this.imagingSessions = null;
            this.imagingSessionsLoading = false;
        },
        
        deleteSession() {
            this.$root.$refs.deleteSessionDialog.ask(this.currentSessionDetails.id);
        },

        findCalibrationFromDetails() {
            const app = this.$root;
            app.findCalibrationFiles(this.currentSessionDetails.id, this.currentSessionDetails.name);
            this.closeSessionDetailsModal();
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
                await this.viewProcessingSession(id, this.allSessionIds);
            } catch (error) {
                console.error('Error grouping flats:', error);
                alert(`Failed to group flats: ${error.response?.data?.detail || error.message}`);
            }
        },

        openCalibrationScoring() {
            const id   = this.currentSessionDetails.id;
            const name = this.currentSessionDetails.name;
            this.closeSessionDetailsModal();
            this.$nextTick(() => {
                this.$root.$refs.calibrationScoringModal.runScoring(id, name);
            });
        },

        openMarkdownEditor() {
            const sessionId = this.currentSessionDetails.id.trim();
            const sessionName = this.currentSessionDetails.name.trim();
            const url = `/editor?session_id=${sessionId}&session_name=${encodeURIComponent(sessionName)}`;
            window.open(url, '_blank');
            this.closeSessionDetailsModal();
        },

        // The set's picture if it was made from this target, and otherwise the newest image that was.
        // A list of one or none, for the template.
        usedInFinal(obj) {
            const picture = this.finalImages?.shown?.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
            const made = (this.historyImages || []).map(image => ({
                image: image.name,
                // Exposures that the user added by hand have no list of frames, and count in full as in the CSV
                groups: image.exposures.some(g => g.used) ? image.exposures.filter(g => g.chosen && g.object === obj.name)
                    .map(g => ({ ...g, count: g.used || g.frames })) : [],
            })).filter(i => i.groups.length);
            const used = made.find(i => i.image === picture) || made[0];
            if (!used) return [];
            const sum = (value) => used.groups.reduce((total, g) => total + value(g), 0);
            return [{ ...used, count: sum(g => g.count), seconds: sum(g => g.count * g.exposure) }];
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
            this.removing = true;
            try {
                const { data } = await ApiService.processingSessions.removeLights(id, groups, true);
                const notes = [];
                if (!data.lights_left) notes.push('No light frames will be left in this set.');
                else if (data.filters_lost.length) notes.push(`No light frames will be left in this set for: ${data.filters_lost.join(', ')}.`);
                const calibration = [['DARK', 'dark'], ['FLAT', 'flat'], ['BIAS', 'bias frame']].filter(([type]) => data.calibration[type])
                    .map(([type, name]) => dashCount(data.calibration[type], name)).join(', ');
                if (calibration) notes.push(`Calibration that nothing else in the set needs will go too: ${calibration}.`);
                notes.push('Only the links in the set\'s folder are removed. Your original FITS files stay, and you can add them again.');
                if (!confirm(`Remove ${dashLights(data.lights, data.hours * 3600)} from this set?\n\n${notes.join('\n\n')}`)) return;
                await ApiService.processingSessions.removeLights(id, groups);
            } catch (error) {
                alert(`Failed to remove the light frames: ${error.response?.data?.detail || error.message}`);
                return;
            } finally {
                this.removing = false;
            }
            this.$root.loadProcessingSessions();
            this.$root.loadImagingSessions();
            if (this.currentSessionDetails?.id === id) await this.viewProcessingSession(id, this.allSessionIds);
            await window.refreshStats();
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
                
                await this.viewProcessingSession(this.currentSessionDetails.id, this.allSessionIds);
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
                if (response.ok) {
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

window.ProcessingSessionDetailsModal = ProcessingSessionDetailsModal;
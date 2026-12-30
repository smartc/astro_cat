"""
What was done to a final image in PixInsight, in words.

Reads the project in a processing set's intermediate folder, or else the
history that PixInsight writes into an XISF file. Nothing is ever changed.

    python processing_history.py <image.xisf | project.pxiproject> [project.pxiproject ...]

An image that was combined from others, such as starless and stars, only has
the last steps in its own history. The project has those of the others too, so
the image is looked up there, by the exact time of its steps or its file name.
"""

import argparse
import base64
import logging
import os
import re
import xml.etree.ElementTree as ET
import zlib
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from xisf import read_header

logger = logging.getLogger(__name__)

IGNORED = {'ImageIdentifier'}
MAX_HISTORY = 64 << 20
NAME = re.compile(r'(?<![\w$."])[A-Za-z_]\w*(?!\w*\s*\()')
CHANNEL = re.compile(r'\[\d+\]')
COMMENT = re.compile(r'//[^\n]*|/\*.*?\*/', re.DOTALL)


@dataclass
class Step:
    process: str
    values: Dict[str, str]
    time: Optional[str]  # in UTC, as PixInsight writes it

    @property
    def key(self):
        return (self.process, self.time) if self.time else None


@dataclass
class View:
    """An image in a project."""
    id: str
    steps: List[Step]
    file: str = ''
    created: str = ''
    names: List[str] = field(default_factory=list)  # also the ones it had before


@dataclass
class Part:
    """Some steps in a row. The name is only given to one of several images that were combined."""
    name: str
    steps: List[Step]


@dataclass
class History:
    parts: List[Part]
    masters: List[str]  # file names of the images it started from
    project: str = ''
    unknown: List[str] = field(default_factory=list)  # images that were used, but aren't in the project
    images: List[str] = field(default_factory=list)  # files that were combined like frames, but are images themselves
    stacked: List[Step] = field(default_factory=list)  # steps of the project's masters, if its own steps don't lead to any

    @property
    def steps(self) -> List[Step]:
        return [s for p in self.parts for s in p.steps]

    @property
    def frames(self) -> List[str]:
        """Names of the light frames that were stacked, with what PixInsight added at the end."""
        return list(dict.fromkeys(name for s in (*self.steps, *self.stacked) for name in _files(s)
                                  if s.process != 'HDRComposition' and name not in self.images))


# ----------------------------------------------------------------------------
# Reading
# ----------------------------------------------------------------------------

def _tag(element) -> str:
    return element.tag.split('}')[-1]


def _steps(element) -> List[Step]:
    steps = []
    for section in element:
        found = [i for i in section.iter() if _tag(i) == 'instance'] if _tag(section) != 'instance' else [section]
        # Steps after the index were undone
        index = section.get('historyIndex')
        if _tag(section) == 'processing' and index and index.isdigit():
            found = found[:int(index)]
        for i in found:
            if i.get('enabled') == 'false':
                continue
            time = next((c.get('start') for c in i if _tag(c) == 'time'), None)
            values = {p.get('id'): (p.get('value') or p.text or '').strip() for p in i if _tag(p) == 'parameter'}
            for table in i:
                if _tag(table) == 'table' and table.get('id') == 'channels':
                    values['channels'] = ','.join(row['id'] for row in _enabled(table) if row.get('id'))
                elif _tag(table) == 'table' and table.get('id') in ('inputData', 'images'):
                    values['frames'] = '\n'.join(_stem(row['path']) for row in _enabled(table) if row.get('path'))
            steps.append(Step(i.get('class') or 'Unknown process', values, time))
    return steps


def _stem(path: str) -> str:
    return Path(re.split(r'[/\\]', path)[-1]).stem


def _enabled(table) -> List[Dict[str, str]]:
    rows = [{cell.get('id'): (cell.get('value') or cell.text or '').strip() for cell in row} for row in table]
    return [row for row in rows if row.get('enabled') == 'true']


def read_project(project: Path) -> List[View]:
    """The images in a project, in the order of the file."""
    stat = (project / 'project.xosm').stat()
    return _read_project(project, stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=4)
def _read_project(project: Path, modified: int, size: int) -> List[View]:
    views = []
    for window in ET.parse(project / 'project.xosm').getroot().iter():
        if _tag(window) != 'ImageWindow':
            continue
        main = next((c for c in window.iter() if _tag(c) == 'MainView'), None)
        if main is None:
            continue
        sections = [c for c in main if _tag(c) in ('initialProcessing', 'processing')]
        steps = [s for section in sections for s in _steps_of(section)]
        views.append(View(
            main.get('id') or '', [s for s in steps if s.process not in IGNORED],
            re.split(r'[/\\]', window.get('filePath') or '')[-1], main.get('creationTime') or '',
            [s.values.get('id', '') for s in steps if s.process == 'ImageIdentifier']))
    return views


def _steps_of(section) -> List[Step]:
    holder = ET.Element('holder')
    holder.append(section)
    return _steps(holder)


def read_image(path: Path) -> List[Step]:
    """The steps in an XISF file's own history."""
    with open(path, 'rb') as f:
        for element in read_header(f, path).iter():
            if element.get('id') != 'PixInsight:ProcessingHistory':
                continue
            kind, *place = (element.get('location') or '').split(':')
            if kind == 'attachment':
                start, length = map(int, place)
                if length > MAX_HISTORY:
                    raise ValueError('The history is too large')
                f.seek(start)
                data = f.read(length)
            elif kind == 'inline':
                data = base64.b64decode(element.text or '')
            else:
                data = (element.text or element.get('value') or '').encode()
            data = _unpack(data, element.get('compression') or '')
            root = ET.fromstring(data.decode('utf-8').strip().rstrip('\0'))
            holder = ET.Element('holder')
            holder.append(root)
            return [s for s in _steps(holder) if s.process not in IGNORED]
    return []


def _unpack(data: bytes, compression: str) -> bytes:
    if not compression:
        return data
    method, size = compression.split(':')[:2]
    size = int(size)
    if size > MAX_HISTORY:
        raise ValueError('The history is too large')
    if method == 'zlib':
        return zlib.decompressobj().decompress(data, size)
    if method == 'zstd':
        import zstandard
        return zstandard.ZstdDecompressor().decompress(data, max_output_size=size)
    raise ValueError(f'The history is packed with {method}, which AstroCat cannot read')


def projects_in(folder: Path) -> List[Path]:
    """The PixInsight projects in a processing set's folder, latest first."""
    found = []
    for base, folders, _ in os.walk(folder / 'intermediate'):
        projects = [f for f in folders if f.endswith('.pxiproject')]
        folders[:] = [f for f in folders if f not in projects]
        found += [Path(base) / f for f in projects if (Path(base) / f / 'project.xosm').is_file()]
    return sorted(found, key=lambda p: (p / 'project.xosm').stat().st_mtime, reverse=True)


# ----------------------------------------------------------------------------
# Following an image back to where it started
# ----------------------------------------------------------------------------

def find_view(views: List[View], steps: List[Step], stem: str) -> Optional[Tuple[View, str]]:
    """The project image that a final image was saved from, and the time up to which its steps count."""
    dated = [s for s in steps if s.time]
    if dated:
        last = dated[-1]
        # The one with the fewest other steps, if several images have this step
        same = [v for v in views if any(s.key == last.key for s in v.steps)]
        if same:
            return min(same, key=lambda v: len(v.steps)), last.time
        return None
    for v in views:
        if v.file and Path(v.file).stem == stem:
            preview = re.fullmatch(r'(.+?)_Preview\d+', v.id)
            origin = preview and next((o for o in views if o.id == preview[1]), None)
            if not v.steps and origin:
                return origin, v.created or '9'
            return v, '9'
    return None


def trace(views: List[View], view: View, until: str = '9', project: str = '') -> History:
    history = History([], [], project)
    done = set()

    def follow(v: View, until: str, name: str, path: tuple):
        steps = [s for s in v.steps if not s.time or s.time <= until]
        if not steps or not _sources(steps[0], v):
            if _master(v.file):
                history.masters.append(v.file)
        for s in steps:
            origins, unknown = _origins(views, s, v, s.time or until)
            history.unknown += unknown
            history.images += [name for name in _files(s) if any(_stem(o.file) == name for o in origins)]
            sources = [o for o in origins if o.id not in path]
            _branches(sources, s, path, name)
            if s.key is None or s.key not in done:
                done.add(s.key)
                if not history.parts or history.parts[-1].name != name:
                    history.parts.append(Part(name, []))
                history.parts[-1].steps.append(s)

    def weight(v, time, path=()):
        steps = [s for s in v.steps if not s.time or s.time <= time]
        others = [o for s in steps for o in _origins(views, s, v, s.time or time)[0]]
        return len(steps) + sum(weight(o, time, (*path, v.id)) for o in others if o.id not in (*path, v.id))

    def _branches(sources, step, path, name):
        time = step.time or '9'
        # What an image shares with one that was split off it, such as its stars, comes first
        for source in sorted(sources, key=lambda v: -weight(v, time)):
            split = [s.key for other in sources if other is not source for s in other.steps[:1] if s.key]
            shared = max((i + 1 for i, s in enumerate(source.steps) if s.key in split), default=0)
            if shared and not any(s.key in done for s in source.steps[:shared]):
                trunk = View(source.id, source.steps[:shared], source.file, source.created, source.names)
                follow(trunk, time, '', (*path, source.id))
                rest = View(source.id, source.steps[shared:], '', source.created, source.names)
                follow(rest, time, source.id, (*path, source.id))
            else:
                follow(source, time, source.id if len(sources) > 1 or name else '', (*path, source.id))

    follow(view, until, '', (view.id,))
    if not history.masters and not history.frames:
        # An image made with a script, for example, doesn't say what it was made from
        whole = [v for v in views if _master(v.file)]
        history.masters = [v.file for v in whole]
        history.stacked = [s for v in whole for s in v.steps]
    history.masters = list(dict.fromkeys(history.masters))
    history.unknown = list(dict.fromkeys(history.unknown))
    return history


def _master(file: str) -> bool:
    return bool(re.search(r'EXPOSURE-|^master', file, re.IGNORECASE))


def _files(step: Step) -> List[str]:
    """Names of the files that a step combined."""
    return [name for name in step.values.get('frames', '').split('\n') if name]


def _origins(views: List[View], step: Step, view: View, time: str) -> Tuple[List[View], List[str]]:
    """The project's images that a step used, and the names of those that aren't in the project."""
    found, unknown = [], []

    def add(source, name=''):
        if source is None:
            unknown.extend([name] if name else [])
        elif source not in found:
            found.append(source)

    def named(name):
        now = next((v for v in views if v.id == name), None)
        return now or next((v for v in views if name in v.names and v.created <= time), None)

    for name in _sources(step, view):
        add(named(name), name)
    for name in _files(step):
        # The latest image that was saved with this name by then
        saved = [v for v in views if v.file and _stem(v.file) == name and v.id != view.id and v.created <= time]
        add(max(saved, key=lambda v: v.created, default=None), name if step.process == 'HDRComposition' else '')
    # The corrected image is a new one, and only its name says what it was made from
    corrected = re.fullmatch(r'(.+)_[AD]BE\d*', view.id)
    if corrected and view.steps and step is view.steps[0] and step.process in (
            'AutomaticBackgroundExtractor', 'DynamicBackgroundExtraction'):
        add(named(corrected[1]))
    return found, unknown


def _sources(step: Step, view: View) -> List[str]:
    """The other images that a step names."""
    if step.process == 'PixelMath':
        expressions = [step.values.get(k, '') for k in ('expression', 'expression1', 'expression2', 'expression3')]
        if step.values.get('useSingleExpression') == 'true':
            expressions = expressions[:1]
        symbols = {n.strip().split('=')[0].strip() for n in step.values.get('symbols', '').split(',')}
        names = [n for e in expressions for n in NAME.findall(CHANNEL.sub('', COMMENT.sub('', e)))]
        return [n for n in dict.fromkeys(names) if n not in symbols and n != view.id]
    if step.process in ('LRGBCombination', 'ChannelCombination'):
        return [c for c in step.values.get('channels', '').split(',') if c and c != view.id]
    return []


# ----------------------------------------------------------------------------
# In words
# ----------------------------------------------------------------------------

def _number(value: str) -> str:
    try:
        return f'{float(value):.2f}'
    except (TypeError, ValueError):
        return value


def _plain(value: str) -> str:
    try:
        return f'{float(value):g}'
    except (TypeError, ValueError):
        return value


def _spaced(name: str) -> str:
    return re.sub(r'(?<=[a-z0-9])(?=[A-Z])', ' ', name)


def _expressions(step: Step) -> List[str]:
    keys = ('expression',) if step.values.get('useSingleExpression') == 'true' else ('expression', 'expression1', 'expression2')
    return [e for e in (re.sub(r'\s+', ' ', COMMENT.sub('', step.values.get(k, ''))).strip() for k in keys) if e]


def blend(step: Step) -> str:
    """'screen' or 'add' if two images were combined in that way."""
    expressions = _expressions(step)
    if step.process != 'PixelMath' or len(expressions) != 1:
        return ''
    plain = re.sub(r'[\s();]', '', expressions[0])
    if re.fullmatch(r'~~[A-Za-z_]\w*\*~[A-Za-z_]\w*', plain):
        return 'screen'
    if re.fullmatch(r'[A-Za-z_]\w*\+[A-Za-z_]\w*', plain):
        return 'add'
    return ''


def _palette(step: Step) -> List[str]:
    """The images that became red, green and blue, if nothing else was done."""
    expressions = _expressions(step)
    if step.process == 'PixelMath' and len(expressions) == 3 and all(re.fullmatch(r'[A-Za-z_]\w*', e) for e in expressions):
        return expressions
    return []


GROUPS = {
    'DrizzleIntegration': 'start', 'ImageIntegration': 'start', 'StarAlignment': 'start', 'GraXpert': 'color',
    **dict.fromkeys(('SpectrophotometricFluxCalibration', 'MultiscaleGradientCorrection', 'GradientCorrection',
                     'AutomaticBackgroundExtractor', 'DynamicBackgroundExtraction', 'BackgroundNeutralization', 'LinearFit',
                     'SpectrophotometricColorCalibration', 'PhotometricColorCalibration', 'ColorCalibration', 'SCNR'), 'color'),
    **dict.fromkeys(('BlurXTerminator', 'NoiseXTerminator', 'StarXTerminator'), 'detail'),
}

STRETCHES = {
    'HistogramTransformation': 'HT', 'GeneralizedHyperbolicStretch': 'GHS', 'MaskedStretch': 'Masked stretch',
    'ArcsinhStretch': 'Arcsinh stretch', 'MultiscaleAdaptiveStretch': 'MAS',
}
GRADIENTS = {
    'MultiscaleGradientCorrection': 'MGC', 'GradientCorrection': 'GradientCorrection',
    'AutomaticBackgroundExtractor': 'ABE', 'DynamicBackgroundExtraction': 'DBE',
}
COLOR = {'SpectrophotometricColorCalibration': 'SPCC', 'PhotometricColorCalibration': 'PCC', 'ColorCalibration': 'ColorCalibration'}


def short(step: Step) -> str:
    """A step in a few characters, with the settings that matter."""
    v, p = step.values, step.process
    if p == 'DrizzleIntegration':
        return f"Drizzle {_plain(v.get('scale', ''))}×, drop {_number(v.get('dropShrink', ''))}"
    if p == 'BlurXTerminator':
        if v.get('correct_only') == 'true':
            return 'BXT correct only'
        return f"BXT {_number(v.get('sharpen_stars', ''))}/{_number(v.get('sharpen_nonstellar', ''))}"
    if p == 'NoiseXTerminator':
        return f"NXT {_number(v.get('denoise', ''))}"
    if p == 'StarXTerminator':
        return 'SXT'
    if p == 'SpectrophotometricFluxCalibration':
        return 'SPFC'
    if p == 'MultiscaleGradientCorrection':
        return f"MGC {_plain(v.get('gradientScale', ''))}"
    if p == 'AutomaticBackgroundExtractor':
        return f"ABE degree {v.get('polyDegree', '')}"
    if p in GRADIENTS:
        return GRADIENTS[p]
    if p in COLOR:
        return f"{COLOR[p]} {v.get('whiteReferenceName', '')}".strip()
    if p == 'GraXpert':
        jobs = [name for key, name in (('backgroundExtraction', 'background'), ('denoising', 'denoise'),
                                       ('deconvolution', 'deconvolution')) if v.get(key) == 'true']
        return ' '.join(('GraXpert', ', '.join(jobs))).strip()
    if p == 'LinearFit':
        return f"Linear fit to {v.get('referenceViewId') or 'another image'}"
    if p == 'ArcsinhStretch':
        return f"Arcsinh stretch {_plain(v.get('stretch', ''))}"
    if p in STRETCHES:
        return STRETCHES[p]
    if p in ('DynamicCrop', 'Crop'):
        return 'Crop'
    if p == 'CurvesTransformation':
        return 'Curves'
    if p == 'ExponentialTransformation':
        return f"Exponential {v.get('functionType', '')}".strip()
    if p == 'StarAlignment':
        return 'Aligned'
    if p == 'Script':
        name = re.split(r'[/\\]', v.get('filePath', ''))[-1].removesuffix('.js') or 'unknown'
        if name == 'ImageSolver':
            return 'Solved'
        return f'Script {_spaced(name)}'
    if p in ('LRGBCombination', 'ChannelCombination'):
        channels = v.get('channels', '').replace(',', ', ')
        return f"{'RGB =' if p == 'ChannelCombination' else 'LRGB with'} {channels}" if channels else _spaced(p)
    if p == 'PixelMath':
        kind = blend(step)
        if kind:
            return 'Screen blend' if kind == 'screen' else 'Added together'
        palette = _palette(step)
        if palette:
            return f"RGB = {', '.join(palette)}"
        text = ' | '.join(_expressions(step)).replace('`', "'")
        return f"PixelMath `{text if len(text) <= 80 else text[:79] + '…'}`"
    return _spaced(p)


def _joined(steps: List[Step]) -> List[str]:
    """The short forms, with equal ones in a row counted."""
    words = []
    for word in map(short, steps):
        if words and words[-1][0] == word:
            words[-1][1] += 1
        else:
            words.append([word, 1])
    return [w if n == 1 else f'{w} ×{n}' for w, n in words]


def technical(history: History) -> List[str]:
    """The steps as list items, one for each stage."""
    lines = []
    for part in history.parts:
        if part.name:
            label = part.name.replace('_', ' ')
            lines.append(f"{label[:1].upper() + label[1:]}: {', '.join(_joined(part.steps))}")
            continue
        groups, last = [], None
        for step in part.steps:
            # What was done to the finished image is one stage
            group = 'finish' if last == 'finish' or blend(step) else GROUPS.get(step.process, 'other')
            if group != last:
                groups.append([])
            groups[-1].append(step)
            last = group
        lines += [' · '.join(_joined(g)) for g in groups]
    if history.unknown:
        lines.append(f"Steps not known for: {', '.join(history.unknown)}")
    return lines


def input_text(masters: List[str]) -> str:
    """The masters by exposure and filter, from the names WBPP gives them."""
    found = []
    for name in masters:
        exposure, filter_name = parse_master(name)
        found.append(' '.join(x for x in (exposure and f'{exposure:g} s', filter_name, 'master') if x)
                     if exposure or filter_name else name)
    return ', '.join(dict.fromkeys(found))


def parse_master(name: str) -> Tuple[Optional[float], Optional[str]]:
    exposure = re.search(r'EXPOSURE-(\d+(?:\.\d+)?)s', name)
    # The name ends at what WBPP puts after it. Filter names can have a dash.
    filter_name = re.search(r'FILTER-(.+?)(?=_(?:mono|RGB|CFA)|_[A-Za-z0-9]+-|\.xisf|$)', name)
    return exposure and float(exposure[1]), filter_name and filter_name[1]


def _list(words: List[str]) -> str:
    words = list(dict.fromkeys(words))
    return ' and '.join(filter(None, (', '.join(words[:-1]), words[-1]))) if words else ''


def astrobin(history: History) -> str:
    """A short description for AstroBin."""
    everything = history.steps
    if not everything:
        return ''
    combined = max((i for i, s in enumerate(everything) if blend(s)), default=None)
    before, after = (everything, []) if combined is None else (everything[:combined], everything[combined + 1:])
    did = lambda steps, *names: [s for s in steps if s.process in names]
    text = []

    drizzle = did(before, 'DrizzleIntegration')
    if drizzle:
        text.append(f"Drizzled at {_plain(drizzle[0].values.get('scale', ''))}×.")
    if did(before, 'HDRComposition'):
        text.append('Exposures combined with HDRComposition.')
    palette = next((_palette(s) for s in before if _palette(s)), None)
    if palette:
        text.append(f"{palette[0]}, {palette[1]} and {palette[2]} mapped to red, green and blue.")
    elif did(everything, 'LRGBCombination'):
        text.append('Luminance combined with the color image.')

    gradients = [GRADIENTS[s.process] for s in before if s.process in GRADIENTS]
    gradients += ['GraXpert' for s in did(before, 'GraXpert') if s.values.get('backgroundExtraction') == 'true']
    color = [COLOR[s.process] + (f" ({s.values['whiteReferenceName']})" if s.values.get('whiteReferenceName') else '')
             for s in before if s.process in COLOR]
    parts = [f'gradients removed with {_list(gradients)}' if gradients else '',
             f'color calibrated with {_list(color)}' if color else '']
    text.append(_sentence([p for p in parts if p]))

    blur = did(before, 'BlurXTerminator')
    sharpened = [s for s in blur if s.values.get('correct_only') != 'true']
    noise = ['NoiseXTerminator'] * bool(did(before, 'NoiseXTerminator'))
    noise += ['GraXpert' for s in did(before, 'GraXpert') if s.values.get('denoising') == 'true']
    parts = [('sharpened' if sharpened else 'star shapes corrected') + ' with BlurXTerminator' if blur else '',
             f'denoised with {_list(noise)}' if noise else '']
    detail = _sentence([p for p in parts if p])
    if did(before, 'StarXTerminator'):
        detail = f'{detail[:-1]}, then stars removed with StarXTerminator.' if detail else 'Stars removed with StarXTerminator.'
    text.append(detail)

    stretched = [s for s in everything if s.process in STRETCHES]
    names = {'HT': 'HistogramTransformation', 'GHS': 'GeneralizedHyperbolicStretch', 'MAS': 'MultiscaleAdaptiveStretch'}
    how = _list([names.get(STRETCHES[s.process], STRETCHES[s.process].lower()) for s in stretched])
    if combined is not None:
        with_what = 'a screen blend' if blend(everything[combined]) == 'screen' else 'PixelMath'
        separately = {p.name for p in history.parts if p.name and any(s.process in STRETCHES for s in p.steps)}
        if did(before, 'StarXTerminator') and len(separately) > 1:
            text.append(f'Starless image and stars stretched separately and combined with {with_what}.')
        else:
            text.append(f'Stretched with {how}.' if how else '')
            text.append(f'Images combined with {with_what}.')
    elif how:
        text.append(f'Stretched with {how}.')

    last = [name for name, found in (
        ('noise reduction', did(after, 'NoiseXTerminator')), ('sharpening', did(after, 'BlurXTerminator')),
        ('curves', did(after, 'CurvesTransformation')), ('color saturation', did(after, 'ColorSaturation')),
        ('stretch', [s for s in after if s.process in STRETCHES]), ('crop', did(after, 'DynamicCrop', 'Crop'))) if found]
    if last:
        text.append(f'Final {_list(last)}.')
    return ' '.join(t for t in text if t)


def _sentence(parts: List[str]) -> str:
    joined = _list(parts)
    return f'{joined[:1].upper()}{joined[1:]}.' if joined else ''


# ----------------------------------------------------------------------------
# A final image
# ----------------------------------------------------------------------------

def of_image(stem: str, xisf_file: Optional[Path], projects: List[Path], view_id: str = '',
             elsewhere: Sequence[Path] = ()) -> Optional[History]:
    """
    The history of a final image, or None if nothing is known about it.

    view_id names a project image to use, as "project name/image", for images
    that were only saved in a form without a history, such as JPEG. Projects elsewhere
    are only searched for the exact steps.
    """
    steps, problems = [], []
    if xisf_file:
        try:
            steps = read_image(xisf_file)
        except (OSError, ValueError, ET.ParseError, ImportError, zlib.error) as e:
            problems.append(f'{xisf_file}: {e}')
        except Exception as e:  # zstandard has an error class of its own
            problems.append(f'{xisf_file}: {type(e).__name__} {e}')
    exact = any(s.time for s in steps)
    for project in (*projects, *(elsewhere if exact and not view_id else ())):
        try:
            views = read_project(project)
        except (OSError, ET.ParseError) as e:
            problems.append(f'{project}: {e}')
            continue
        if view_id:
            name, _, wanted = view_id.partition('/')
            view = next((v for v in views if v.id == wanted), None) if name == project.stem else None
            found = view and (view, '9')
        else:
            found = find_view(views, steps, stem)
        if found:
            return trace(views, *found, project=project.name)
    for problem in problems:
        logger.warning('Could not read the processing history: %s', problem)
    if not steps:
        return None
    own = View(stem, steps)
    return trace([own], own)


def results(projects: List[Path]) -> List[str]:
    """Project images that no other image was made from, latest first, as of_image() takes them."""
    found = []
    for project in projects:
        try:
            views = read_project(project)
        except (OSError, ET.ParseError):
            continue
        used = {o.id for v in views for s in v.steps for o in _origins(views, s, v, s.time or '9')[0]}
        found += [(max(s.time or '' for s in v.steps), f'{project.stem}/{v.id}')
                  for v in views if v.steps and v.id not in used]
    return [name for _, name in sorted(found, reverse=True)]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('files', nargs='+', type=Path)
    files = parser.parse_args().files
    projects = [f for f in files if f.suffix == '.pxiproject']
    images = [f for f in files if f not in projects]
    wanted = [(f.stem, f, '') for f in images] or [(name, None, name) for name in results(projects)]
    for stem, file, view_id in wanted:
        history = of_image(stem, file, projects, view_id)
        print(f'\n{stem}')
        if not history:
            print('  No processing history found')
            continue
        if history.masters:
            print(f'  Input: {input_text(history.masters)}')
        print('\n'.join(f'  - {line}' for line in technical(history)))
        print(f'  AstroBin: {astrobin(history)}')


if __name__ == '__main__':
    main()

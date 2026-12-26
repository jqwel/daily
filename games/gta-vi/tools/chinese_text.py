"""Render Chinese from bilingual resources in simplified script, preserving the source identifiers."""
from functools import lru_cache
import re

from opencc import OpenCC

_converter = OpenCC("t2s")
# In these constructions 覆 describes a physical covering or an overturning.
_cover = re.compile(r"覆(?=[上在于於])|(?<=[倾傾])覆")
_particle = re.compile(
    r"(?<=[看听带望跟顺沿穿走坐站躺睡跑笑哭说写读拿抱握摸捧提背夹披贴抓盯瞪挂挥想着守伴陪忙骑开朝戴留放用拉点拖亮盖载烧忍挺弯跪抱露藏等蹲])著"
    r"(?!名|作|称|书|述|录|者)|(?<=意味)著|(?<=代表)著|(?<=象征)著|(?<=有)著(?!名|作|称|述|书|录)"
)
_variants = str.maketrans("羣牀祕擡峯啓喫", "群床秘抬峰启吃")


@lru_cache(maxsize=32768)
def simplified(text):
    if not text or text.isascii():
        return text
    # Keep a literal cover separate from the ambiguous single-character entry in OpenCC.
    parts = []
    start = 0
    for match in _cover.finditer(text):
        parts.extend((_converter.convert(text[start:match.start()]), "覆"))
        start = match.end()
    parts.append(_converter.convert(text[start:]))
    return _particle.sub("着", "".join(parts).translate(_variants))

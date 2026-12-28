from hnca_stt.vtt import OutCue, format_timestamp, parse_zoom_vtt, render_vtt, split_speaker

ZOOM = """WEBVTT

1
00:00:11.220 --> 00:00:11.900
Anh Lực: Ừm!

2
00:01:04.170 --> 00:01:20.449
Cô Lan: mặt ý con đường
tiếp theo

3
00:02:00.000 --> 00:02:02.500
Ví dụ như thế nào? Có hai việc: một và hai

NOTE đây là ghi chú, không phải cue

4
00:02:03,000 --> 00:02:04,500
Ghi hình đã bắt đầu
"""


def test_parse_zoom_vtt_reads_times_speakers_and_joins_multiline_text() -> None:
    cues = parse_zoom_vtt(ZOOM)

    assert [(c.start, c.end, c.speaker, c.text) for c in cues] == [
        (11.22, 11.9, "Anh Lực", "Ừm!"),
        (64.17, 80.449, "Cô Lan", "mặt ý con đường tiếp theo"),
        (120.0, 122.5, None, "Ví dụ như thế nào? Có hai việc: một và hai"),
        (123.0, 124.5, None, "Ghi hình đã bắt đầu"),
    ]


def test_parse_zoom_vtt_accepts_hours_minutes_form_and_crlf() -> None:
    cues = parse_zoom_vtt("WEBVTT\r\n\r\n1:02:03.004 --> 1:02:04.5\r\nAnh Bình: xin chào\r\n")

    assert [(c.start, c.end, c.speaker) for c in cues] == [(3723.004, 3724.5, "Anh Bình")]


def test_split_speaker_rejects_a_sentence_that_merely_contains_a_colon() -> None:
    assert split_speaker("Anh Lực: ừm") == ("Anh Lực", "ừm")
    assert split_speaker("Bạn có hiểu không? Có: hiểu rồi") == (None, "Bạn có hiểu không? Có: hiểu rồi")
    assert split_speaker("một hai ba bốn năm sáu bảy tám chín: mười") == (None, "một hai ba bốn năm sáu bảy tám chín: mười")


def test_split_speaker_accepts_a_name_of_sixty_characters_and_eight_words_but_not_more() -> None:
    sixty = "A" * 60
    eight_words = " ".join(["Tên"] * 8)

    assert split_speaker(f"{sixty}: xin chào") == (sixty, "xin chào")
    assert split_speaker(f"{sixty}B: xin chào") == (None, f"{sixty}B: xin chào")
    assert split_speaker(f"{eight_words}: xin chào") == (eight_words, "xin chào")
    assert split_speaker(f"{eight_words} nữa: xin chào") == (None, f"{eight_words} nữa: xin chào")


def test_format_timestamp_never_rounds_up_to_sixty_seconds() -> None:
    assert format_timestamp(59.9996) == "00:01:00.000"
    assert format_timestamp(3723.004) == "01:02:03.004"
    assert format_timestamp(-1) == "00:00:00.000"


def test_render_vtt_writes_voice_tags_numbers_cues_and_escapes_markup() -> None:
    text = render_vtt(
        [
            OutCue(1.0, 2.5, "Cô Lan", "Xin chào <các> bạn & mọi người."),
            OutCue(3.0, 4.0, None, "Không có tên."),
            OutCue(5.0, 6.0, "Tên>lạ", "x"),
        ]
    )

    assert text == (
        "WEBVTT\n\n"
        "1\n00:00:01.000 --> 00:00:02.500\n<v Cô Lan>Xin chào &lt;các&gt; bạn &amp; mọi người.\n\n"
        "2\n00:00:03.000 --> 00:00:04.000\nKhông có tên.\n\n"
        "3\n00:00:05.000 --> 00:00:06.000\n<v Tên&gt;lạ>x\n\n"
    )


def test_render_then_parse_roundtrip_keeps_times_and_text() -> None:
    rendered = render_vtt([OutCue(1.25, 2.5, None, "một hai ba")])

    parsed = parse_zoom_vtt(rendered)

    assert [(c.start, c.end, c.text) for c in parsed] == [(1.25, 2.5, "một hai ba")]


CC = """WEBVTT

00:19:46.000 --> 00:19:58.000
Paklat

00:19:58.000 --> 00:20:00.000
Ví dụ: hôm nay học tiếng Anh ạ,

00:20:00.000 --> 00:20:02.000
Okay, dạ

00:20:02.000 --> 00:20:04.000
Lớp mình có ba phần nghe, nói, đọc
"""


def test_parse_zoom_vtt_of_a_caption_file_keeps_every_cue_whole_and_names_no_speaker() -> None:
    cues = parse_zoom_vtt(CC)

    assert [(c.start, c.end, c.speaker, c.text) for c in cues] == [
        (1186.0, 1198.0, None, "Paklat"),
        (1198.0, 1200.0, None, "Ví dụ: hôm nay học tiếng Anh ạ,"),
        (1200.0, 1202.0, None, "Okay, dạ"),
        (1202.0, 1204.0, None, "Lớp mình có ba phần nghe, nói, đọc"),
    ]


def test_parse_zoom_vtt_of_a_transcript_file_still_names_speakers_when_most_cues_have_one() -> None:
    cues = parse_zoom_vtt(
        "WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nAnh Lực: một\n\n2\n00:00:02.000 --> 00:00:03.000\nAnh Lực: hai\n\n"
        "3\n00:00:03.000 --> 00:00:04.000\nCô Lan: ba\n\n4\n00:00:04.000 --> 00:00:05.000\nkhông có tên\n"
    )

    assert [(c.speaker, c.text) for c in cues] == [
        ("Anh Lực", "một"),
        ("Anh Lực", "hai"),
        ("Cô Lan", "ba"),
        (None, "không có tên"),
    ]

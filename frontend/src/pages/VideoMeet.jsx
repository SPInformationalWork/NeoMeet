import { useEffect, useRef, useState } from "react";
import io from "socket.io-client";
import { IconButton, TextField, Snackbar } from "@mui/material";
import { Button } from "@mui/material";
import VideocamIcon from "@mui/icons-material/Videocam";
import VideocamOffIcon from "@mui/icons-material/VideocamOff";
import CallEndIcon from "@mui/icons-material/CallEnd";
import MicIcon from "@mui/icons-material/Mic";
import MicOffIcon from "@mui/icons-material/MicOff";
import ScreenShareIcon from "@mui/icons-material/ScreenShare";
import StopScreenShareIcon from "@mui/icons-material/StopScreenShare";
import ChatIcon from "@mui/icons-material/Chat";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";

import styles from "../styles/videoComponent.module.css";

const server_url =
  import.meta.env.VITE_SOCKET_URL || "https://neomeet.onrender.com";

// Derive TURN host from socket URL (same EC2 server runs coturn)
const turnHost = (() => {
  try {
    return new URL(server_url).hostname;
  } catch {
    return "localhost";
  }
})();

const peerConfigConnections = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: `stun:${turnHost}:3478` },
    {
      urls: `turn:${turnHost}:3478`,
      username: "neomeet",
      credential: "neomeet123",
    },
    {
      urls: `turn:${turnHost}:3478?transport=tcp`,
      username: "neomeet",
      credential: "neomeet123",
    },
  ],
};

export default function VideoMeetComponent() {
  const socketRef = useRef();
  const socketIdRef = useRef();
  const localVideoref = useRef();
  const connectionsRef = useRef({});
  const pendingCandidatesRef = useRef({});
  const videoRef = useRef([]);

  let [videoAvailable, setVideoAvailable] = useState(true);
  let [audioAvailable, setAudioAvailable] = useState(true);
  let [video, setVideo] = useState(false);
  let [audio, setAudio] = useState();
  let [screen, setScreen] = useState();
  let [showModal, setModal] = useState(true);
  let [screenAvailable, setScreenAvailable] = useState();
  let [messages, setMessages] = useState([]);
  let [message, setMessage] = useState("");
  let [newMessages, setNewMessages] = useState(0);
  let [askForUsername, setAskForUsername] = useState(true);
  let [username, setUsername] = useState("");
  let [videos, setVideos] = useState([]);
  const [copySnackbar, setCopySnackbar] = useState(false);

  // ---------- HELPERS ----------

  // Replace tracks on an existing peer connection, or add if new
  const updatePeerTracks = (peerId) => {
    const pc = connectionsRef.current[peerId];
    if (!pc || !window.localStream) return;

    const senders = pc.getSenders();
    let needsRenegotiation = false;

    window.localStream.getTracks().forEach((track) => {
      const existingSender = senders.find(
        (s) => s.track && s.track.kind === track.kind
      );
      if (existingSender) {
        existingSender.replaceTrack(track);
      } else {
        pc.addTrack(track, window.localStream);
        needsRenegotiation = true;
      }
    });

    if (needsRenegotiation) {
      sendOffer(peerId);
    }
  };

  // Create and send an offer to a peer
  const sendOffer = (peerId) => {
    const pc = connectionsRef.current[peerId];
    if (!pc) return;

    pc.createOffer()
      .then((description) => {
        pc.setLocalDescription(description)
          .then(() => {
            socketRef.current.emit(
              "signal",
              peerId,
              JSON.stringify({ sdp: pc.localDescription })
            );
          })
          .catch((e) => console.log(e));
      })
      .catch((e) => console.log(e));
  };

  // Flush queued ICE candidates after remote description is set
  const flushPendingCandidates = (peerId) => {
    const pending = pendingCandidatesRef.current[peerId];
    if (pending && pending.length > 0) {
      pending.forEach((ice) => {
        connectionsRef.current[peerId]
          .addIceCandidate(new RTCIceCandidate(ice))
          .catch((e) => console.log(e));
      });
      delete pendingCandidatesRef.current[peerId];
    }
  };

  let silence = () => {
    let ctx = new AudioContext();
    let oscillator = ctx.createOscillator();
    let dst = oscillator.connect(ctx.createMediaStreamDestination());
    oscillator.start();
    ctx.resume();
    return Object.assign(dst.stream.getAudioTracks()[0], { enabled: false });
  };

  let black = ({ width = 640, height = 480 } = {}) => {
    let canvas = Object.assign(document.createElement("canvas"), {
      width,
      height,
    });
    canvas.getContext("2d").fillRect(0, 0, width, height);
    let stream = canvas.captureStream();
    return Object.assign(stream.getVideoTracks()[0], { enabled: false });
  };

  // ---------- LIFECYCLE ----------

  useEffect(() => {
    getPermissions();

    return () => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
      try {
        if (window.localStream) {
          window.localStream.getTracks().forEach((track) => track.stop());
        }
      } catch (e) {}
      // Close all peer connections
      Object.values(connectionsRef.current).forEach((pc) => pc.close());
      connectionsRef.current = {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (video !== undefined && audio !== undefined) {
      getUserMedia();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, audio]);

  useEffect(() => {
    if (screen !== undefined) {
      getDisplayMedia();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // ---------- MEDIA ----------

  const getPermissions = async () => {
    try {
      const videoPermission = await navigator.mediaDevices.getUserMedia({
        video: true,
      });
      if (videoPermission) {
        setVideoAvailable(true);
        videoPermission.getTracks().forEach((t) => t.stop());
      } else {
        setVideoAvailable(false);
      }

      const audioPermission = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });
      if (audioPermission) {
        setAudioAvailable(true);
        audioPermission.getTracks().forEach((t) => t.stop());
      } else {
        setAudioAvailable(false);
      }

      if (navigator.mediaDevices.getDisplayMedia) {
        setScreenAvailable(true);
      } else {
        setScreenAvailable(false);
      }

      if (videoAvailable || audioAvailable) {
        const userMediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoAvailable,
          audio: audioAvailable,
        });
        if (userMediaStream) {
          window.localStream = userMediaStream;
          if (localVideoref.current) {
            localVideoref.current.srcObject = userMediaStream;
          }
        }
      }
    } catch (error) {
      console.log(error);
    }
  };

  let getMedia = () => {
    setVideo(videoAvailable);
    setAudio(audioAvailable);
    connectToSocketServer();
  };

  let getUserMedia = () => {
    if ((video && videoAvailable) || (audio && audioAvailable)) {
      navigator.mediaDevices
        .getUserMedia({ video: video, audio: audio })
        .then(getUserMediaSuccess)
        .catch((e) => console.log(e));
    } else {
      try {
        let tracks = localVideoref.current.srcObject.getTracks();
        tracks.forEach((track) => track.stop());
      } catch (e) {}
    }
  };

  let getUserMediaSuccess = (stream) => {
    try {
      window.localStream.getTracks().forEach((track) => track.stop());
    } catch (e) {
      console.log(e);
    }

    window.localStream = stream;
    localVideoref.current.srcObject = stream;

    for (let id in connectionsRef.current) {
      if (id === socketIdRef.current) continue;
      updatePeerTracks(id);
    }

    stream.getTracks().forEach(
      (track) =>
        (track.onended = () => {
          setVideo(false);
          setAudio(false);

          try {
            let tracks = localVideoref.current.srcObject.getTracks();
            tracks.forEach((track) => track.stop());
          } catch (e) {
            console.log(e);
          }

          let blackSilence = (...args) =>
            new MediaStream([black(...args), silence()]);
          window.localStream = blackSilence();
          localVideoref.current.srcObject = window.localStream;

          for (let id in connectionsRef.current) {
            if (id === socketIdRef.current) continue;
            updatePeerTracks(id);
          }
        })
    );
  };

  let getDisplayMedia = () => {
    if (screen) {
      if (navigator.mediaDevices.getDisplayMedia) {
        navigator.mediaDevices
          .getDisplayMedia({ video: true, audio: true })
          .then(getDisplayMediaSuccess)
          .catch((e) => console.log(e));
      }
    }
  };

  let getDisplayMediaSuccess = (stream) => {
    try {
      window.localStream.getTracks().forEach((track) => track.stop());
    } catch (e) {
      console.log(e);
    }

    window.localStream = stream;
    localVideoref.current.srcObject = stream;

    for (let id in connectionsRef.current) {
      if (id === socketIdRef.current) continue;
      updatePeerTracks(id);
    }

    stream.getTracks().forEach(
      (track) =>
        (track.onended = () => {
          setScreen(false);

          try {
            let tracks = localVideoref.current.srcObject.getTracks();
            tracks.forEach((track) => track.stop());
          } catch (e) {
            console.log(e);
          }

          let blackSilence = (...args) =>
            new MediaStream([black(...args), silence()]);
          window.localStream = blackSilence();
          localVideoref.current.srcObject = window.localStream;

          getUserMedia();
        })
    );
  };

  // ---------- SIGNALING ----------

  let gotMessageFromServer = (fromId, message) => {
    var signal = JSON.parse(message);

    if (fromId === socketIdRef.current) return;

    const pc = connectionsRef.current[fromId];
    if (!pc) {
      console.warn("Signal from unknown peer", fromId, "— queuing");
      // Queue the entire signal for later processing
      if (!pendingCandidatesRef.current[fromId]) {
        pendingCandidatesRef.current[fromId] = [];
      }
      if (signal.ice) {
        pendingCandidatesRef.current[fromId].push(signal.ice);
      }
      return;
    }

    if (signal.sdp) {
      pc.setRemoteDescription(new RTCSessionDescription(signal.sdp))
        .then(() => {
          flushPendingCandidates(fromId);

          if (signal.sdp.type === "offer") {
            pc.createAnswer()
              .then((description) => {
                pc.setLocalDescription(description)
                  .then(() => {
                    socketRef.current.emit(
                      "signal",
                      fromId,
                      JSON.stringify({ sdp: pc.localDescription })
                    );
                  })
                  .catch((e) => console.log("setLocalDescription error:", e));
              })
              .catch((e) => console.log("createAnswer error:", e));
          }
        })
        .catch((e) => console.log("setRemoteDescription error:", e));
    }

    if (signal.ice) {
      if (pc.remoteDescription && pc.remoteDescription.type) {
        pc.addIceCandidate(new RTCIceCandidate(signal.ice)).catch((e) =>
          console.log("addIceCandidate error:", e)
        );
      } else {
        if (!pendingCandidatesRef.current[fromId]) {
          pendingCandidatesRef.current[fromId] = [];
        }
        pendingCandidatesRef.current[fromId].push(signal.ice);
      }
    }
  };

  let connectToSocketServer = () => {
    socketRef.current = io.connect(server_url);

    socketRef.current.on("signal", gotMessageFromServer);

    socketRef.current.on("connect", () => {
      socketRef.current.emit("join-call", window.location.href);
      socketIdRef.current = socketRef.current.id;

      socketRef.current.on("chat-message", addMessage);

      socketRef.current.on("user-left", (id) => {
        // Close and clean up the peer connection
        if (connectionsRef.current[id]) {
          connectionsRef.current[id].close();
          delete connectionsRef.current[id];
        }
        delete pendingCandidatesRef.current[id];
        setVideos((videos) => videos.filter((video) => video.socketId !== id));
      });

      socketRef.current.on("user-joined", (id, clients) => {
        clients.forEach((socketListId) => {
          // Never create a peer connection to ourselves
          if (socketListId === socketIdRef.current) return;

          // Skip if connection already exists and is not closed
          if (
            connectionsRef.current[socketListId] &&
            connectionsRef.current[socketListId].connectionState !== "closed"
          ) {
            return;
          }

          const pc = new RTCPeerConnection(peerConfigConnections);
          connectionsRef.current[socketListId] = pc;

          // Send ICE candidates to peer
          pc.onicecandidate = (event) => {
            if (event.candidate != null) {
              socketRef.current.emit(
                "signal",
                socketListId,
                JSON.stringify({ ice: event.candidate })
              );
            }
          };

          // Monitor connection state for debugging
          pc.oniceconnectionstatechange = () => {
            console.log(
              `ICE state [${socketListId}]:`,
              pc.iceConnectionState
            );
            if (
              pc.iceConnectionState === "failed" ||
              pc.iceConnectionState === "disconnected"
            ) {
              console.warn("ICE failed/disconnected for peer", socketListId);
            }
          };

          // Handle renegotiation when tracks change
          pc.onnegotiationneeded = () => {
            if (id === socketIdRef.current) {
              // Only the original joiner sends offers on renegotiation
              sendOffer(socketListId);
            }
          };

          // Receive remote tracks (modern API)
          pc.ontrack = (event) => {
            const remoteStream = event.streams[0];
            if (!remoteStream) return;

            console.log(
              `ontrack from [${socketListId}]: kind=${event.track.kind}`
            );

            setVideos((prev) => {
              const exists = prev.find(
                (v) => v.socketId === socketListId
              );
              let updated;
              if (exists) {
                updated = prev.map((v) =>
                  v.socketId === socketListId
                    ? { ...v, stream: remoteStream }
                    : v
                );
              } else {
                updated = [
                  ...prev,
                  {
                    socketId: socketListId,
                    stream: remoteStream,
                    autoplay: true,
                    playsinline: true,
                  },
                ];
              }
              videoRef.current = updated;
              return updated;
            });
          };

          // Add local tracks to the peer connection
          if (window.localStream) {
            window.localStream.getTracks().forEach((track) => {
              pc.addTrack(track, window.localStream);
            });
          } else {
            let blackSilence = (...args) =>
              new MediaStream([black(...args), silence()]);
            window.localStream = blackSilence();
            window.localStream.getTracks().forEach((track) => {
              pc.addTrack(track, window.localStream);
            });
          }
        });

        // The joining user creates offers to all existing peers
        if (id === socketIdRef.current) {
          for (let id2 in connectionsRef.current) {
            if (id2 === socketIdRef.current) continue;
            sendOffer(id2);
          }
        }
      });
    });
  };

  // ---------- CONTROLS ----------

  let handleVideo = () => {
    setVideo(!video);
  };

  let handleAudio = () => {
    setAudio(!audio);
  };

  let handleScreen = () => {
    setScreen(!screen);
  };

  let handleEndCall = () => {
    try {
      let tracks = localVideoref.current.srcObject.getTracks();
      tracks.forEach((track) => track.stop());
    } catch (e) {}
    window.location.href = "/";
  };

  let closeChat = () => {
    setModal(false);
  };

  const addMessage = (data, sender, socketIdSender) => {
    setMessages((prevMessages) => [
      ...prevMessages,
      { sender: sender, data: data },
    ]);
    if (socketIdSender !== socketIdRef.current) {
      setNewMessages((prevNewMessages) => prevNewMessages + 1);
    }
  };

  let sendMessage = () => {
    if (!message || !socketRef.current) return;
    socketRef.current.emit("chat-message", message, username);
    setMessage("");
  };

  let handleKeyPress = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  let connect = () => {
    setAskForUsername(false);
    getMedia();
  };

  const copyMeetingCode = () => {
    const meetingLink = window.location.href;
    navigator.clipboard.writeText(meetingLink);
    setCopySnackbar(true);
  };

  // ---------- RENDER ----------
  return (
    <div className={styles.pageWrapper}>
      {askForUsername === true ? (
        <div className={styles.lobbyContainer}>
          <h2 className={styles.lobbyTitle}>Enter into Lobby</h2>

          <div className={styles.lobbyControls}>
            <TextField
              id="outlined-basic"
              label="Username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              variant="outlined"
              size="small"
            />
            <Button variant="contained" onClick={connect}>
              Connect
            </Button>
          </div>

          <div className={styles.lobbyPreview}>
            <video
              ref={localVideoref}
              autoPlay
              muted
              className={styles.lobbyVideo}
            ></video>
          </div>
        </div>
      ) : (
        <div className={styles.meetContainer}>
          {/* CHAT PANEL */}
          {showModal && (
            <aside className={styles.chatPanel}>
              <div className={styles.chatHeader}>
                <h3>Chat</h3>
                <button className={styles.closeChatBtn} onClick={closeChat}>
                  x
                </button>
              </div>

              <div className={styles.chatBody}>
                {messages.length ? (
                  messages.map((item, index) => (
                    <div key={index} className={styles.chatMessage}>
                      <div className={styles.chatSender}>{item.sender}</div>
                      <div className={styles.chatText}>{item.data}</div>
                    </div>
                  ))
                ) : (
                  <div className={styles.emptyChat}>No messages yet</div>
                )}
              </div>

              <div className={styles.chatInput}>
                <TextField
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={handleKeyPress}
                  placeholder="Type a message..."
                  size="small"
                  fullWidth
                />
                <Button variant="contained" onClick={sendMessage}>
                  Send
                </Button>
              </div>

              {/* Copy Meeting Code Section */}
              <div
                style={{
                  padding: "15px",
                  borderTop: "1px solid rgba(255,255,255,0.1)",
                  backgroundColor: "rgba(0,0,0,0.2)",
                }}
              >
                <div
                  style={{
                    marginBottom: "8px",
                    color: "#b0b0b0",
                    fontSize: "12px",
                  }}
                >
                  Meeting Code
                </div>
                <div
                  style={{
                    display: "flex",
                    gap: "8px",
                    alignItems: "center",
                  }}
                >
                  <TextField
                    value={window.location.pathname.substring(1)}
                    size="small"
                    fullWidth
                    slotProps={{
                      input: {
                        readOnly: true,
                        style: { color: "#fff", fontSize: "14px" },
                      },
                    }}
                  />
                  <IconButton
                    onClick={copyMeetingCode}
                    size="small"
                    style={{ backgroundColor: "#018CCB", color: "#fff" }}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </div>
              </div>
            </aside>
          )}

          {/* MAIN AREA */}
          <main className={styles.mainArea}>
            <div className={styles.conferenceWrap}>
              {/* Large Main Video */}
              <div className={styles.primaryVideo}>
                {videos.length > 0 ? (
                  <video
                    ref={(ref) => {
                      if (ref && videos[0] && videos[0].stream) {
                        if (ref.srcObject !== videos[0].stream) {
                          ref.srcObject = videos[0].stream;
                          ref.play().catch(() => {});
                        }
                      }
                    }}
                    autoPlay
                    playsInline
                    className={styles.largeVideo}
                  ></video>
                ) : (
                  <video
                    ref={(ref) => {
                      if (ref && window.localStream) {
                        if (ref.srcObject !== window.localStream) {
                          ref.srcObject = window.localStream;
                        }
                      }
                    }}
                    autoPlay
                    muted
                    className={styles.largeVideo}
                  ></video>
                )}
              </div>

              {/* Conference Grid — other remote participants */}
              <div className={styles.conferenceGrid}>
                {videos.slice(1).map((video) => (
                  <div key={video.socketId} className={styles.gridItem}>
                    <video
                      data-socket={video.socketId}
                      ref={(ref) => {
                        if (ref && video.stream) {
                          if (ref.srcObject !== video.stream) {
                            ref.srcObject = video.stream;
                            ref.play().catch(() => {});
                          }
                        }
                      }}
                      autoPlay
                      playsInline
                      className={styles.gridVideo}
                    ></video>
                  </div>
                ))}
              </div>
            </div>

            {/* Local camera thumbnail (always visible during call) */}
            <div className={styles.localThumb}>
              <video
                ref={localVideoref}
                autoPlay
                muted
                className={styles.localVideo}
              ></video>
            </div>

            {/* BOTTOM CONTROL BAR */}
            <div className={styles.controlBar}>
              <IconButton
                onClick={copyMeetingCode}
                className={styles.controlButton}
                size="large"
                title="Copy Meeting Link"
              >
                <ContentCopyIcon />
              </IconButton>

              <IconButton
                onClick={handleVideo}
                className={styles.controlButton}
                size="large"
              >
                {video ? <VideocamIcon /> : <VideocamOffIcon />}
              </IconButton>

              <IconButton
                onClick={handleEndCall}
                sx={{ background: "#ff4d4d", color: "white" }}
                size="large"
              >
                <CallEndIcon />
              </IconButton>

              <IconButton
                onClick={handleAudio}
                className={styles.controlButton}
                size="large"
              >
                {audio ? <MicIcon /> : <MicOffIcon />}
              </IconButton>

              {screenAvailable && (
                <IconButton
                  onClick={handleScreen}
                  className={styles.controlButton}
                  size="large"
                >
                  {screen ? <StopScreenShareIcon /> : <ScreenShareIcon />}
                </IconButton>
              )}

              <IconButton
                onClick={() => setModal(!showModal)}
                className={styles.controlButton}
                size="large"
              >
                <ChatIcon />
              </IconButton>
            </div>
          </main>
        </div>
      )}

      <Snackbar
        open={copySnackbar}
        autoHideDuration={3000}
        onClose={() => setCopySnackbar(false)}
        message="Meeting link copied to clipboard!"
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
    </div>
  );
}

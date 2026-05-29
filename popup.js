document.addEventListener("DOMContentLoaded", () => {
  const reloaderForm = document.getElementById("reloaderForm");
  const toggleBtn = document.getElementById("toggleBtn");
  const intervalInput = document.getElementById("intervalInput");
  const progressContainer = document.getElementById("progressContainer");
  const progressBar = document.getElementById("progressBar");
  const countdownText = document.getElementById("countdownText");

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || !tabs[0]) return;
    const tabId = tabs[0].id;

    // Check active status when popup opens
    chrome.runtime.sendMessage({ action: "getStatus", tabId: tabId }, (response) => {
      if (response && response.running) {
        setUiActive(response.timeLeft, response.timeTotal);
        intervalInput.value = response.timeTotal;
      } else {
        if (response?.savedSeconds) {
          intervalInput.value = response.savedSeconds;
        }
        intervalInput.focus();
      }
    });

    // Handle form submission (Triggers on button click OR pressing Enter)
    reloaderForm.addEventListener("submit", (e) => {
      e.preventDefault(); // Prevents default form reload behavior

      if (toggleBtn.textContent === "Enable") {
        const seconds = parseInt(intervalInput.value, 10);
        if (isNaN(seconds) || seconds <= 0) {
          intervalInput.style.borderColor = "red";
          return;
        }
        intervalInput.style.borderColor = "";

        chrome.runtime.sendMessage({ action: "startTimer", tabId: tabId, seconds: seconds }, () => {
          setUiActive(seconds, seconds);
        });
      } else {
        chrome.runtime.sendMessage({ action: "stopTimer", tabId: tabId }, () => {
          setUiInactive(true);
        });
      }
    });

    // Listen to live timer ticks from background.js
    chrome.runtime.onMessage.addListener((message) => {
      if (message.action === "tick" && message.tabId === tabId) {
        updateProgressBar(message.timeLeft, message.timeTotal);
      }
    });

    function setUiActive(timeLeft, timeTotal) {
      toggleBtn.textContent = "Disable";
      intervalInput.disabled = true;
      progressContainer.style.display = "block";
      countdownText.style.display = "block";
      updateProgressBar(timeLeft, timeTotal);
      toggleBtn.focus(); // Move focus to the disable button
    }

    function setUiInactive(keepInterval = true) {
      toggleBtn.textContent = "Enable";
      intervalInput.disabled = false;
      if (!keepInterval) {
        intervalInput.value = "";
      }
      progressContainer.style.display = "none";
      countdownText.style.display = "none";
      progressBar.style.width = "100%";
      intervalInput.focus(); // Return focus back to input
    }

    function updateProgressBar(timeLeft, timeTotal) {
      const percentage = (timeLeft / timeTotal) * 100;
      progressBar.style.width = `${percentage}%`;
      countdownText.textContent = `${timeLeft}s remaining`;
    }
  });
});